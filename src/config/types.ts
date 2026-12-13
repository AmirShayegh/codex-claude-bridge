import { z } from 'zod';
import { ModelSelectorSchema } from '../utils/input-validation.js';

// Config-local severity enum — avoids cross-layer import from review/types.ts
const BlockOnSeveritySchema = z.enum(['critical', 'major', 'minor', 'suggestion', 'nitpick']);

// The review providers the bridge can target. Single source of truth for the
// config `provider` enum and the per-provider recommended-model map below.
const ProviderSchema = z.enum(['codex', 'gemini']);
export type ReviewProvider = z.infer<typeof ProviderSchema>;

// Narrow a raw provider string (e.g. the nullable sessions.provider column) to a
// ReviewProvider, mapping unknown/legacy values to null instead of casting.
export function toReviewProvider(value: string | null | undefined): ReviewProvider | null {
  const parsed = ProviderSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

// Models we officially document and recommend, per provider. Used for
// error-message tips and README copy — NOT a blocking allowlist. Users who
// pass a different model via .reviewbridge.json, the MCP `model` param, or the
// CLI --model flag are forwarded to the backend as-is; we just don't advertise
// anything outside this set. See L-006 for the policy.
export const RECOMMENDED_MODELS = {
  codex: ['gpt-6.3-astra', 'gpt-5.6-sol'],
  // agy model strings (effort is part of the name); from `agy models`.
  gemini: ['Gemini 4 Argon (High)', 'Gemini 3.8 Flash (High)', 'Gemini 3.8 Flash (Medium)'],
} as const satisfies Record<ReviewProvider, readonly string[]>;
export type RecommendedModel = (typeof RECOMMENDED_MODELS)[ReviewProvider][number];

// Provider-neutral capability tiers. A caller that does not want to track
// model ids picks a tier by difficulty/urgency and each backend maps it to its
// own model, so the choice survives provider failover. These are reserved
// selector words, like 'latest'; any other string is forwarded as a model id.
//   max      — hardest problems: architecture, concurrency, security, subtle bugs.
//   balanced — the default line: everyday code and plan review.
//   fast     — cheap and quick: small diffs, precommit sanity, style, iteration loops.
export const REVIEW_TIERS = ['max', 'balanced', 'fast'] as const;
export type ReviewTier = (typeof REVIEW_TIERS)[number];
export const ReviewTierSchema = z.enum(REVIEW_TIERS);

export function isReviewTier(value: string | undefined): value is ReviewTier {
  return (REVIEW_TIERS as readonly string[]).includes(value ?? '');
}

export const TIER_MODELS: Record<ReviewProvider, Record<ReviewTier, string>> = {
  codex: { max: 'gpt-6.3-astra', balanced: 'gpt-5.6-sol', fast: 'gpt-5.6-luna' },
  gemini: {
    max: 'Gemini 4 Argon (High)',
    balanced: 'Gemini 3.8 Flash (High)',
    fast: 'Gemini 3.8 Flash (Medium)',
  },
};

// Reverse lookup: the tier a provider-specific model id stands for, if it is one
// of that provider's tier models. Lets a failover carry `gpt-6.3-astra` to Gemini
// as `max` instead of dropping it and letting Gemini pick its default (ISS-048).
export function tierForModel(provider: ReviewProvider, model: string): ReviewTier | undefined {
  const wanted = model.trim().toLowerCase();
  for (const tier of REVIEW_TIERS) {
    if (TIER_MODELS[provider][tier].toLowerCase() === wanted) return tier;
  }
  return undefined;
}

// Shared one-liner for tool/CLI help so every surface explains tiers the same way.
export const TIER_HELP =
  '"max" (hardest problems — architecture, concurrency, security, subtle bugs), "balanced" ' +
  '(everyday review), or "fast" (small diffs, precommit sanity, quick iteration). Tiers map per ' +
  'provider (Codex: gpt-6.3-astra / gpt-5.6-sol / gpt-5.6-luna; Gemini: 4 Argon (High) / ' +
  '3.8 Flash (High) / 3.8 Flash (Medium)) and survive failover.';

// The `tier` and `model` parameter descriptions name each other so a caller
// reading either lands on the right parameter. The old text said "pick a tier"
// inside the `model` field, and callers passed `tier:` — which no tool accepted
// and the schema silently stripped (ISS-054).
export const TIER_PARAM_HELP =
  'Pick the reviewing model by capability tier instead of by id: ' +
  TIER_HELP +
  ' Pass either tier or model, not both.';
export const MODEL_PARAM_HELP =
  'Override the configured default model for this call with a concrete id (e.g. "gpt-5.6-sol") ' +
  'or "latest". To choose by capability use the tier parameter instead (a tier word is still ' +
  'accepted here). May be combined with session_id to change model mid-session; without it a ' +
  'resumed session keeps the model it was recorded with. Compare returned resolved and observed ' +
  'labels for runtime changes.';

export const PlanReviewStandardsSchema = z.object({
  focus: z.array(z.string()).default(['architecture', 'feasibility']),
  depth: z.enum(['quick', 'thorough']).default('thorough'),
});

export const CodeReviewStandardsSchema = z.object({
  criteria: z.array(z.string()).default(['bugs', 'security', 'performance', 'style']),
  require_tests: z.boolean().default(true),
});

export const PrecommitStandardsSchema = z.object({
  auto_diff: z.boolean().default(true),
  block_on: z.array(BlockOnSeveritySchema).default(['critical', 'major']),
});

export const ReviewStandardsSchema = z.object({
  plan_review: PlanReviewStandardsSchema.default(() => PlanReviewStandardsSchema.parse({})),
  code_review: CodeReviewStandardsSchema.default(() => CodeReviewStandardsSchema.parse({})),
  precommit: PrecommitStandardsSchema.default(() => PrecommitStandardsSchema.parse({})),
});

export const ReviewBridgeConfigSchema = z.object({
  // Explicit provider selection only — no implicit env-based auto-switching.
  provider: ProviderSchema.default('codex'),
  // No schema-level default — each backend resolves its own default model at
  // construction. A config value or per-call override takes precedence.
  model: ModelSelectorSchema.optional(),
  // Path to a `codex` binary to spawn instead of the one bundled with
  // @openai/codex-sdk. Escape hatch for when the vendored binary is missing or
  // unusable — e.g. macOS XProtect trashing it as a false positive — so the
  // bridge can point at a working system install (which codex → e.g.
  // ~/.local/bin/codex). Falls back to the env var CODEX_PATH, then the bundled
  // binary. Codex provider only.
  codex_path: z.string().optional(),
  reasoning_effort: z.enum(['low', 'medium', 'high']).default('medium'),
  timeout_seconds: z.number().int().positive().default(300),
  // Optional wall-clock ceiling for ONE WHOLE review call, across every chunk
  // and retry. `timeout_seconds` bounds a single provider turn, so a chunked
  // review could legitimately run N times that long; this bounds the caller's
  // total wait instead (ISS-046). Unset = no whole-review ceiling.
  review_deadline_seconds: z.number().int().positive().optional(),
  max_chunk_tokens: z.number().int().positive().default(8000),
  review_standards: ReviewStandardsSchema.default(() => ReviewStandardsSchema.parse({})),
  project_context: z.string().default(''),
  copilot_instructions: z.boolean().default(true),
  // Over MCP, a review that auto-captures a diff must say WHERE with `cwd`.
  // Without it the bridge captured from its launch directory, which for a
  // caller in a worktree or a second checkout is silently the wrong repository
  // (ISS-047). Set false to restore the launch-directory default for a server
  // that only ever serves the repository it was started in. Explicit diffs and
  // the CLI (whose default is the caller's own directory) are unaffected.
  require_cwd: z.boolean().default(true),
  // When a review fails because the configured provider is out of usage /
  // unavailable, automatically retry through the other provider. On by default;
  // set false for strict single-provider behavior (CI determinism, or to avoid
  // sending a diff to a second vendor on failover).
  fallback: z.boolean().default(true),
  // Review mode. 'single' = one provider only; 'failover' = one provider, fall
  // back to the other when it's out of usage (default); 'deliberate' = both
  // providers review (plan + code) and the bridge returns a structured
  // agreement/disagreement map for the caller to synthesize; 'deliberate-deep' =
  // deliberate plus a cross-review round where each provider adjudicates the
  // other's divergent findings (confirmed/disputed/unsure). Optional — when unset
  // it's derived from `fallback` (false → single, else failover) so 1.1.0 configs
  // keep working.
  mode: z.enum(['single', 'failover', 'deliberate', 'deliberate-deep']).optional(),
});

export type ReviewBridgeConfig = z.infer<typeof ReviewBridgeConfigSchema>;
export const DEFAULT_CONFIG: ReviewBridgeConfig = ReviewBridgeConfigSchema.parse({});
