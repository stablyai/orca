import type { AutomaticAccountSwitchProvider } from './automatic-switch-providers'

export type AccountSwitchRunningSessionsPreference = 'ask' | 'move' | 'keep'

/** How the caller that triggered a manual account selection handles running sessions. */
export type ManualAccountSwitchClientMode = 'interactive' | 'cli' | 'headless'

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

export const MANUAL_ACCOUNT_SWITCH_BLOCKED_MESSAGES: Readonly<
  Record<ManualAccountSwitchBlockedReason, string>
> = {
  opencode_separate_profile:
    'This conversation belongs to a separate OpenCode profile. Switch back to that profile to continue.',
  codex_history_isolated: 'Turn on Share Codex history across accounts to move this session.',
  terminal_draft: 'Finish or clear your draft to move this terminal.',
  unverified_conversation: "Orca couldn't verify this conversation. Leave it open and try again.",
  shared_conversation:
    'Another pane is showing this conversation. Close the duplicate pane to move it.',
  agent_team_member:
    'This terminal belongs to a Claude Agent Team and stays on its current account.',
  viewer_cannot_follow: 'A connected viewer cannot follow a restart of this terminal.',
  saved_layout_differs: 'This pane layout changed before the terminal could restart.',
  restart_failed: 'This terminal could not restart onto the selected account.'
}

export type ManualAccountSwitchBlockedGroup = {
  reason: ManualAccountSwitchBlockedReason
  count: number
  message: string
}

export type ManualAccountSwitchCounts = {
  chats: number
  terminals: number
  /** Subset of `chats + terminals` that are orchestration workers. */
  workers: number
}

export type ManualAccountSwitchDecision = 'ask' | 'move' | 'keep' | 'none'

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

export type ManualAccountSwitchAnswerAction = 'move' | 'keep'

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
  if (reasons.length === 0) {
    return []
  }
  const counts = new Map<ManualAccountSwitchBlockedReason, number>()
  for (const reason of reasons) {
    counts.set(reason, (counts.get(reason) ?? 0) + 1)
  }
  return Array.from(counts, ([reason, count]) => ({
    reason,
    count,
    message: MANUAL_ACCOUNT_SWITCH_BLOCKED_MESSAGES[reason]
  }))
}
