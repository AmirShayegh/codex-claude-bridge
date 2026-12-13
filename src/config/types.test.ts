import { describe, it, expect } from 'vitest';
import {
  ReviewBridgeConfigSchema,
  DEFAULT_CONFIG,
  RECOMMENDED_MODELS,
  TIER_MODELS,
  REVIEW_TIERS,
  isReviewTier,
} from './types.js';
import type { ReviewBridgeConfig } from './types.js';

describe('ReviewBridgeConfigSchema', () => {
  it('parses empty object to full defaults', () => {
    const result = ReviewBridgeConfigSchema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) {
      const config: ReviewBridgeConfig = result.data;
      // model is intentionally undefined at the schema level — each backend
      // resolves its own default at construction (T-015).
      expect(config.model).toBeUndefined();
      expect(config.reasoning_effort).toBe('medium');
      expect(config.timeout_seconds).toBe(300);
      expect(config.max_chunk_tokens).toBe(8000);
      expect(config.project_context).toBe('');
      expect(config.review_standards.plan_review.focus).toEqual(['architecture', 'feasibility']);
      expect(config.review_standards.plan_review.depth).toBe('thorough');
      expect(config.review_standards.code_review.criteria).toEqual([
        'bugs',
        'security',
        'performance',
        'style',
      ]);
      expect(config.review_standards.code_review.require_tests).toBe(true);
      expect(config.review_standards.precommit.auto_diff).toBe(true);
      expect(config.review_standards.precommit.block_on).toEqual(['critical', 'major']);
    }
  });

  it('accepts an optional whole-review deadline and leaves it unset by default (ISS-046)', () => {
    expect(ReviewBridgeConfigSchema.parse({}).review_deadline_seconds).toBeUndefined();
    expect(
      ReviewBridgeConfigSchema.parse({ review_deadline_seconds: 900 }).review_deadline_seconds,
    ).toBe(900);
    expect(() => ReviewBridgeConfigSchema.parse({ review_deadline_seconds: 0 })).toThrow();
    expect(() => ReviewBridgeConfigSchema.parse({ review_deadline_seconds: 1.5 })).toThrow();
  });

  it('merges partial config with defaults', () => {
    const partial = {
      model: 'gpt-5.4',
      timeout_seconds: 120,
    };
    const result = ReviewBridgeConfigSchema.safeParse(partial);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.model).toBe('gpt-5.4');
      expect(result.data.timeout_seconds).toBe(120);
      // Defaults for unspecified fields
      expect(result.data.reasoning_effort).toBe('medium');
      expect(result.data.review_standards.plan_review.depth).toBe('thorough');
    }
  });

  it('merges partial nested config with defaults', () => {
    const partial = {
      review_standards: {
        code_review: {
          require_tests: false,
        },
      },
    };
    const result = ReviewBridgeConfigSchema.safeParse(partial);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.review_standards.code_review.require_tests).toBe(false);
      // Other review_standards defaults preserved
      expect(result.data.review_standards.plan_review.depth).toBe('thorough');
    }
  });

  it('accepts any non-empty model string (allowlist is documentation, not enforcement)', () => {
    // The RECOMMENDED_MODELS constant scopes what we document and recommend,
    // but users are free to set any model string — no blocking gate.
    for (const model of ['gpt-5.5', 'gpt-5.4', 'gpt-5.3-codex', 'experimental-model-x']) {
      const result = ReviewBridgeConfigSchema.safeParse({ model });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.model).toBe(model);
      }
    }
  });

  it('trims a model selector before storing it', () => {
    const result = ReviewBridgeConfigSchema.safeParse({ model: '  experimental-model-x  ' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.model).toBe('experimental-model-x');
  });

  it('accepts a model selector at the 200-character boundary after trimming', () => {
    const model = 'x'.repeat(200);
    const result = ReviewBridgeConfigSchema.safeParse({ model: `  ${model}  ` });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.model).toBe(model);
  });

  it('rejects empty, overlong, and control-character model selectors', () => {
    for (const model of [
      '',
      '   ',
      'x'.repeat(201),
      'safe\nforged',
      `safe${String.fromCharCode(0x7f)}forged`,
      `safe${String.fromCharCode(0x85)}forged`,
    ]) {
      expect(ReviewBridgeConfigSchema.safeParse({ model }).success).toBe(false);
    }
  });

  it('rejects invalid reasoning_effort value', () => {
    const result = ReviewBridgeConfigSchema.safeParse({ reasoning_effort: 'ultra' });
    expect(result.success).toBe(false);
  });

  it('rejects negative timeout_seconds', () => {
    const result = ReviewBridgeConfigSchema.safeParse({ timeout_seconds: -1 });
    expect(result.success).toBe(false);
  });

  it('rejects non-number timeout_seconds', () => {
    const result = ReviewBridgeConfigSchema.safeParse({ timeout_seconds: 'fast' });
    expect(result.success).toBe(false);
  });

  it('rejects non-integer timeout_seconds', () => {
    const result = ReviewBridgeConfigSchema.safeParse({ timeout_seconds: 30.5 });
    expect(result.success).toBe(false);
  });

  it('rejects zero timeout_seconds', () => {
    const result = ReviewBridgeConfigSchema.safeParse({ timeout_seconds: 0 });
    expect(result.success).toBe(false);
  });

  it('requires cwd for auto-capture by default and lets a deployment relax it (ISS-047)', () => {
    expect(ReviewBridgeConfigSchema.parse({}).require_cwd).toBe(true);
    expect(ReviewBridgeConfigSchema.parse({ require_cwd: false }).require_cwd).toBe(false);
    expect(ReviewBridgeConfigSchema.safeParse({ require_cwd: 'yes' }).success).toBe(false);
  });

  it('parses a full valid config', () => {
    const full = {
      provider: 'codex',
      model: 'gpt-5.4',
      reasoning_effort: 'high',
      timeout_seconds: 600,
      max_chunk_tokens: 12000,
      project_context: 'React SPA with GraphQL backend',
      copilot_instructions: true,
      require_cwd: false,
      fallback: false,
      mode: 'deliberate',
      review_standards: {
        plan_review: {
          focus: ['security', 'scalability'],
          depth: 'quick',
        },
        code_review: {
          criteria: ['bugs', 'security'],
          require_tests: false,
        },
        precommit: {
          auto_diff: false,
          block_on: ['critical'],
        },
      },
    };
    const result = ReviewBridgeConfigSchema.safeParse(full);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual(full);
    }
  });

  it('rejects invalid block_on severity strings', () => {
    const result = ReviewBridgeConfigSchema.safeParse({
      review_standards: {
        precommit: {
          block_on: ['critical', 'blocker'],
        },
      },
    });
    expect(result.success).toBe(false);
  });

  it('defaults max_chunk_tokens to 8000', () => {
    const result = ReviewBridgeConfigSchema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.max_chunk_tokens).toBe(8000);
    }
  });

  it('allows custom max_chunk_tokens', () => {
    const result = ReviewBridgeConfigSchema.safeParse({ max_chunk_tokens: 16000 });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.max_chunk_tokens).toBe(16000);
    }
  });

  it('rejects max_chunk_tokens of 0', () => {
    const result = ReviewBridgeConfigSchema.safeParse({ max_chunk_tokens: 0 });
    expect(result.success).toBe(false);
  });

  it('accepts all valid block_on severities', () => {
    const result = ReviewBridgeConfigSchema.safeParse({
      review_standards: {
        precommit: {
          block_on: ['critical', 'major', 'minor', 'suggestion', 'nitpick'],
        },
      },
    });
    expect(result.success).toBe(true);
  });
});

describe('DEFAULT_CONFIG', () => {
  it('has all expected default values', () => {
    expect(DEFAULT_CONFIG.model).toBeUndefined();
    expect(DEFAULT_CONFIG.reasoning_effort).toBe('medium');
    expect(DEFAULT_CONFIG.timeout_seconds).toBe(300);
    expect(DEFAULT_CONFIG.max_chunk_tokens).toBe(8000);
    expect(DEFAULT_CONFIG.project_context).toBe('');
    expect(DEFAULT_CONFIG.review_standards.precommit.block_on).toEqual(['critical', 'major']);
  });

  it('matches parsing an empty object', () => {
    const parsed = ReviewBridgeConfigSchema.parse({});
    expect(DEFAULT_CONFIG).toEqual(parsed);
  });
});

describe('provider selection', () => {
  it('defaults to codex when unspecified (zero breaking change for existing installs)', () => {
    const result = ReviewBridgeConfigSchema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.provider).toBe('codex');
  });

  it('accepts an explicit gemini provider', () => {
    const result = ReviewBridgeConfigSchema.safeParse({ provider: 'gemini' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.provider).toBe('gemini');
  });

  it('rejects an unknown provider (explicit selection only, no implicit switching)', () => {
    expect(ReviewBridgeConfigSchema.safeParse({ provider: 'claude' }).success).toBe(false);
  });
});

describe('RECOMMENDED_MODELS', () => {
  it('is keyed by provider and is documentation, not an enforced allowlist', () => {
    // recommend-not-enforce (L-006): these models seed error tips and README copy,
    // never a blocking gate — see "accepts any non-empty model string" above.
    expect(RECOMMENDED_MODELS.codex).toEqual(['gpt-6.3-astra', 'gpt-5.6-sol']);
    expect(Array.isArray(RECOMMENDED_MODELS.gemini)).toBe(true);
    expect(RECOMMENDED_MODELS.gemini).toEqual([
      'Gemini 4 Argon (High)',
      'Gemini 3.8 Flash (High)',
      'Gemini 3.8 Flash (Medium)',
    ]);
  });
});

describe('review tiers', () => {
  it('maps every tier for every provider to a concrete model id', () => {
    for (const provider of ['codex', 'gemini'] as const) {
      for (const tier of REVIEW_TIERS) {
        expect(TIER_MODELS[provider][tier]).toMatch(/\S/);
      }
    }
    expect(TIER_MODELS.codex).toEqual({
      max: 'gpt-6.3-astra',
      balanced: 'gpt-5.6-sol',
      fast: 'gpt-5.6-luna',
    });
    expect(TIER_MODELS.gemini).toEqual({
      max: 'Gemini 4 Argon (High)',
      balanced: 'Gemini 3.8 Flash (High)',
      fast: 'Gemini 3.8 Flash (Medium)',
    });
  });

  it('recognises only the reserved tier words, never model ids or "latest"', () => {
    expect(isReviewTier('max')).toBe(true);
    expect(isReviewTier('fast')).toBe(true);
    expect(isReviewTier('latest')).toBe(false);
    expect(isReviewTier('gpt-6.3-astra')).toBe(false);
    expect(isReviewTier(undefined)).toBe(false);
  });
});
