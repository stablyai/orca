import type { ClaudeAccountSwitchRunningSessions } from '../claude/claude-account-switch-settings'

export const ANTIGRAVITY_AUTO_SWITCH_STRATEGIES = ['either', 'gemini', '3p'] as const
export type AntigravityAutoSwitchStrategy = (typeof ANTIGRAVITY_AUTO_SWITCH_STRATEGIES)[number]
export const DEFAULT_ANTIGRAVITY_AUTO_SWITCH_STRATEGY: AntigravityAutoSwitchStrategy = 'either'

export function resolveAntigravityAutoSwitchStrategy(
  value: unknown
): AntigravityAutoSwitchStrategy {
  return value === 'gemini' || value === '3p' ? value : DEFAULT_ANTIGRAVITY_AUTO_SWITCH_STRATEGY
}

export const sameAntigravityAutoSwitchStrategy = (a: unknown, b: unknown): boolean =>
  resolveAntigravityAutoSwitchStrategy(a) === resolveAntigravityAutoSwitchStrategy(b)

export type AntigravityAccountSwitchSettings = {
  /** What a switch of agy's login does with agy running in terminals; absent means 'ask'. */
  antigravityAccountSwitchRunningSessions?: ClaudeAccountSwitchRunningSessions
  /** Which Antigravity quota pool(s) may trigger an automatic host login switch; absent means 'either'. */
  antigravityAutoSwitchStrategy?: AntigravityAutoSwitchStrategy
}
