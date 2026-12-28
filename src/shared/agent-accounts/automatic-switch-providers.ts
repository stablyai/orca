/** Agents whose saved accounts automatic switching rotates through. */
export const AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS = [
  'claude',
  'codex',
  'antigravity',
  'opencode',
  'devin',
  'muse'
] as const
export type AutomaticAccountSwitchProvider = (typeof AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS)[number]
