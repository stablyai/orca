import type { AutomaticAccountSwitchProvider } from './automatic-switch-providers'

export type AccountSwitchRunningSessionsPreference = 'ask' | 'move' | 'keep'
export type ManualAccountSwitchClientMode = 'interactive' | 'cli' | 'headless'
export type ManualAccountSwitchDecision = 'ask' | 'move' | 'keep' | 'none'
export type ManualAccountSwitchAnswerAction = 'move' | 'keep'
export type ManualAccountSwitchBlockedReason =
  | 'opencode_separate_profile'
  | 'codex_history_isolated'
  | 'terminal_draft'
  | 'unverified_conversation'
  | 'shared_conversation'
  | 'agent_team_member'
  | 'viewer_cannot_follow'
  | 'saved_layout_differs'
  | 'restart_failed'

// Every blocked reason comes from a terminal move; `many` follows "N terminals:".
export const MANUAL_ACCOUNT_SWITCH_BLOCKED_MESSAGES: Readonly<
  Record<ManualAccountSwitchBlockedReason, { one: string; many: string }>
> = {
  opencode_separate_profile: {
    one: 'This terminal uses a different OpenCode profile. Switch back to that profile to continue.',
    many: 'They use a different OpenCode profile. Switch back to that profile to continue.'
  },
  codex_history_isolated: {
    one: 'Turn on Share Codex history across accounts to move this terminal.',
    many: 'Turn on Share Codex history across accounts to move them.'
  },
  terminal_draft: {
    one: 'Finish or clear your draft to move this terminal.',
    many: 'Finish or clear your draft to move them.'
  },
  unverified_conversation: {
    one: "Orca couldn't check this terminal. Switch accounts again to retry.",
    many: "Orca couldn't check them. Switch accounts again to retry."
  },
  shared_conversation: {
    one: 'Another pane shows the same agent. Close the duplicate pane to move this terminal.',
    many: 'Another pane shows the same agent. Close the duplicate panes to move them.'
  },
  agent_team_member: {
    one: 'This terminal is part of a Claude agent team and stays on its account.',
    many: 'They are part of a Claude agent team and stay on their account.'
  },
  viewer_cannot_follow: {
    one: 'A connected viewer can’t follow this terminal. Close it there, then switch accounts again.',
    many: 'A connected viewer can’t follow them. Close them there, then switch accounts again.'
  },
  saved_layout_differs: {
    one: 'This terminal’s layout changed. Switch accounts again to move it.',
    many: 'Their layout changed. Switch accounts again to move them.'
  },
  restart_failed: {
    one: 'This terminal couldn’t restart on the new account. Switch accounts again to retry.',
    many: 'They couldn’t restart on the new account. Switch accounts again to retry.'
  }
}

export const manualAccountSwitchBlockedLine = (
  reason: ManualAccountSwitchBlockedReason,
  count: number
): string => {
  const copy = MANUAL_ACCOUNT_SWITCH_BLOCKED_MESSAGES[reason]
  return count === 1 ? copy.one : `${count} terminals: ${copy.many}`
}

export type ManualAccountSwitchBlockedGroup = {
  reason: ManualAccountSwitchBlockedReason
  count: number
  message: string
}
export type ManualAccountSwitchCounts = {
  chats: number
  terminals: number
  workers: number
  limitStopped?: number
  busy?: number
}
export type ManualAccountSwitchResult = {
  decision: ManualAccountSwitchDecision
  provider: AutomaticAccountSwitchProvider
  generation: string
  targetAccountId: string | null
  targetLabel: string
  counts: ManualAccountSwitchCounts
  blocked: ManualAccountSwitchBlockedGroup[]
  limitedMoved: number
  keptCount: number
  askId?: string
}
export type ManualAccountSwitchAnswerParams = {
  askId: string
  action: ManualAccountSwitchAnswerAction
  remember?: boolean
}
export type ManualAccountSwitchAnswerResult = {
  accepted: boolean
  stale?: true
  moved: ManualAccountSwitchCounts
  deferred: ManualAccountSwitchCounts
  blocked: ManualAccountSwitchBlockedGroup[]
  preferenceSaved?: boolean
}

export function groupManualAccountSwitchBlocked(
  reasons: readonly ManualAccountSwitchBlockedReason[]
): ManualAccountSwitchBlockedGroup[] {
  const counts = new Map<ManualAccountSwitchBlockedReason, number>()
  for (const r of reasons) {
    counts.set(r, (counts.get(r) ?? 0) + 1)
  }
  return Array.from(counts, ([reason, count]) => ({
    reason,
    count,
    message: manualAccountSwitchBlockedLine(reason, count)
  }))
}
