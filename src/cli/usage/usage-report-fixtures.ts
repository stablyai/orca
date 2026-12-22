import type {
  ProviderRateLimits,
  RateLimitState
} from '../../shared/agent-usage/rate-limits/rate-limit-types'

export const NOW = Date.parse('2026-12-21T12:00:00Z')
export const HOUR = 3_600_000

export function limits(
  provider: ProviderRateLimits['provider'],
  overrides: Partial<ProviderRateLimits> = {}
): ProviderRateLimits {
  return {
    provider,
    session: {
      usedPercent: 22,
      windowMinutes: 300,
      resetsAt: NOW + 2 * HOUR,
      resetDescription: null
    },
    weekly: {
      usedPercent: 19,
      windowMinutes: 10_080,
      resetsAt: NOW + 125 * HOUR,
      resetDescription: null
    },
    updatedAt: NOW - 60_000,
    error: null,
    status: 'ok',
    ...overrides
  }
}

export function state(overrides: Partial<RateLimitState>): RateLimitState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the report reads only provider readings and account lists.
  return {
    claude: null,
    codex: null,
    gemini: null,
    opencodeGo: null,
    kimi: null,
    minimax: null,
    grok: null,
    antigravity: null,
    cursor: null,
    copilot: null,
    zcode: null,
    muse: null,
    deepseek: null,
    mistralVibe: null,
    inactiveClaudeAccounts: [],
    inactiveCodexAccounts: [],
    ...overrides
  } as RateLimitState
}
