import type { ActiveRateLimitProvider } from './service-types'

/** Per-provider retry and backoff counters; every provider joins these maps from one place. */
export function createProviderCountMap(): Record<ActiveRateLimitProvider, number> {
  return {
    claude: 0,
    codex: 0,
    gemini: 0,
    'opencode-go': 0,
    kimi: 0,
    minimax: 0,
    grok: 0,
    antigravity: 0,
    cursor: 0,
    copilot: 0,
    zcode: 0,
    muse: 0,
    deepseek: 0,
    'mistral-vibe': 0,
    'fireworks-nexus': 0
  }
}
