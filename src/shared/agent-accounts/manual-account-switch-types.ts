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

// Every blocked reason comes from a terminal move. `one` is the notice's lone line; `it` and
// `them` follow "1 terminal:" and "N terminals:".
export const MANUAL_ACCOUNT_SWITCH_BLOCKED_MESSAGES: Readonly<
  Record<ManualAccountSwitchBlockedReason, { one: string; it: string; them: string }>
> = {
  opencode_separate_profile: {
    one: 'This terminal uses a different OpenCode profile. Switch back to that profile to continue.',
    it: 'Uses a different OpenCode profile. Switch back to that profile to move it.',
    them: 'Use a different OpenCode profile. Switch back to that profile to move them.'
  },
  codex_history_isolated: {
    one: 'Turn on Share Codex history across accounts to move this terminal.',
    it: 'Turn on Share Codex history across accounts to move it.',
    them: 'Turn on Share Codex history across accounts to move them.'
  },
  terminal_draft: {
    one: 'Finish or clear your draft to move this terminal.',
    it: 'Finish or clear your draft to move it.',
    them: 'Finish or clear your draft to move them.'
  },
  unverified_conversation: {
    one: "Orca couldn't check this terminal. Switch accounts again to retry.",
    it: "Orca couldn't check it. Switch accounts again to retry.",
    them: "Orca couldn't check them. Switch accounts again to retry."
  },
  shared_conversation: {
    one: 'Another pane shows the same agent. Close the duplicate pane to move this terminal.',
    it: 'Another pane shows the same agent. Close the duplicate pane to move it.',
    them: 'Other panes show the same agents. Close the duplicate panes to move them.'
  },
  agent_team_member: {
    one: 'This terminal is part of a Claude agent team and stays on its account.',
    it: 'Part of a Claude agent team, so it stays on its account.',
    them: 'Part of a Claude agent team, so they stay on their account.'
  },
  viewer_cannot_follow: {
    one: "A connected viewer can't follow this terminal. Close it there, then switch accounts again.",
    it: "A connected viewer can't follow it. Close it there, then switch accounts again.",
    them: "A connected viewer can't follow them. Close them there, then switch accounts again."
  },
  saved_layout_differs: {
    one: "This terminal's layout changed. Switch accounts again to move it.",
    it: 'Its layout changed. Switch accounts again to move it.',
    them: 'Their layout changed. Switch accounts again to move them.'
  },
  restart_failed: {
    one: "This terminal couldn't restart on the new account. Switch accounts again to retry.",
    it: "It couldn't restart on the new account. Switch accounts again to retry.",
    them: "They couldn't restart on the new account. Switch accounts again to retry."
  }
}

/** "2 terminals: Finish or clear your draft to move them." */
export const manualAccountSwitchCountedLine = (
  reason: ManualAccountSwitchBlockedReason,
  count: number
): string => {
  const copy = MANUAL_ACCOUNT_SWITCH_BLOCKED_MESSAGES[reason]
  return count === 1 ? `1 terminal: ${copy.it}` : `${count} terminals: ${copy.them}`
}

/** The notice and CLI line: the lone sentence for one terminal, the counted line for more. */
export const manualAccountSwitchBlockedLine = (
  reason: ManualAccountSwitchBlockedReason,
  count: number
): string =>
  count === 1
    ? MANUAL_ACCOUNT_SWITCH_BLOCKED_MESSAGES[reason].one
    : manualAccountSwitchCountedLine(reason, count)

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
