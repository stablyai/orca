import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentProviderSessionMetadata } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { RuntimePtyWorktreeRecord } from '../../runtime/terminal/records/runtime-terminal-state-records'
import type { AutomaticAccountSwitchSkipReason } from './automatic-switch-reason'

export type AutomaticSwitchProvider = AgentSessionRecord['provider']

export type AutomaticSwitchOnwardCause = 'signed-out' | 'quota' | 'prediction-denied'

export type AutomaticAccountSwitchTerminalSubject = {
  kind: 'terminal'
  paneKey: string
  ptyId: string
  transcriptPath?: string
  model?: string
  resumes: boolean
}

export type AutomaticAccountSwitchCut = {
  id: string
  record?: AgentSessionRecord
  subject?: AutomaticAccountSwitchTerminalSubject
  cut: HostUsageLimitCut & { turnEndedAt: number }
  home: AgentSessionAccountHome
  launchedAccountId?: string
  /** Set when hopping onward from a switched-to account that failed on continue. */
  onward?: {
    accountId: string
    signedOutAt: number
    cause?: AutomaticSwitchOnwardCause
    resetsAt?: number
  }
}

export type HostAutomaticAccountSwitchRequest = {
  provider: AutomaticSwitchProvider
  hostId: string
  cuts: readonly AutomaticAccountSwitchCut[]
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
  commitAtCut: <T>(cut: AutomaticAccountSwitchCut, run: () => Promise<T>) => Promise<T | undefined>
}

export type AutomaticAccountSwitchSkip = {
  cut: AutomaticAccountSwitchCut
  reason: AutomaticAccountSwitchSkipReason
  /** Present when an onward hop stopped on a signed-out account. */
  onwardFrom?: string
  onwardCause?: AutomaticSwitchOnwardCause
  hop?: number
  /** For `stays-on-profile`: the profile this chat keeps and the one new chats use. */
  profiles?: { from: string; to: string }
}

export type AutomaticAccountSwitchResult =
  | (AutomaticAccountSwitchCut & {
      movedFrom?: string
      movedTo?: string
      onwardCause?: AutomaticSwitchOnwardCause
      hop?: number
      handledHops?: ReadonlyMap<string, number | undefined>
      handled?: readonly AutomaticAccountSwitchCut[]
      skippedReasons?: readonly AutomaticAccountSwitchSkip[]
    })
  | {
      reasons: readonly AutomaticAccountSwitchSkip[]
      /** Not decided this attempt (agy was busy): the sweep tries them again. Never also in `reasons`. */
      deferred?: readonly AutomaticAccountSwitchCut[]
    }

export type AutomaticSwitchTerminalPane = {
  agent: TuiAgent
  pty: RuntimePtyWorktreeRecord
  /** Status/transition pane key (`tabId:leafId`), matching `agentTransitions.phaseOf(paneKey)`. */
  paneKey: string
  session: AgentProviderSessionMetadata | null
  cannotFollow?: boolean
}

export type AutomaticSwitchTerminalLimit = {
  resetsAt?: number
  group?: string
  cause?: 'quota' | 'prediction-denied'
}

export type AutomaticSwitchTerminalAdapter = {
  agents: readonly TuiAgent[]
  panes(): Promise<readonly AutomaticSwitchTerminalPane[]>
  ptyIds?(): Iterable<string>
  sessionRowPaneKeys?(sessionId: string): Iterable<string>
  paneForKey?(paneKey: string): AutomaticSwitchTerminalPane | null
  limit?(row: AgentStatusIpcPayload, now: number): AutomaticSwitchTerminalLimit | null
  paneAccount(pane: AutomaticSwitchTerminalPane): string | null | undefined
  hostAccount(): string | null
  noteOffHostLimit?(accountId: string | null, resetAt: number, now: number, group?: string): void
  isAccountSpent?(
    accountId: string | null,
    cooldowns: Readonly<Record<string, number>> | undefined,
    now: number,
    group?: string
  ): boolean
  resumes: boolean
  continueBeforePaste?(
    pane: AutomaticSwitchTerminalPane,
    ptyId: string
  ): Promise<string | undefined>
  paneStillMoves?(pane: AutomaticSwitchTerminalPane): boolean | Promise<boolean>
  noteRestarted?(
    ptyId: string,
    accountId: string | null | undefined,
    context?: { previousPtyId: string; session: AgentProviderSessionMetadata | null }
  ): void
}

export type AutomaticSwitchAdapter = {
  provider: AutomaticSwitchProvider
  /** Undefined when available, null when spent with no known reset. */
  targetHold?(
    account: string | null | undefined,
    group: string | undefined,
    now: number
  ): number | null | undefined
  label: string
  after(): number
  idle(): boolean
  stateKey(now: number): string
  /** Display only: true when another saved account could take a limited chat over. */
  hasOtherAccount?: () => boolean
  holdsAcquire?: boolean
  /** Join a concurrent host move without starting another selection. */
  followHostMove?: (
    cutId: string,
    source: string,
    at: number,
    onward: boolean,
    commit: boolean
  ) => boolean
  /** Returns the currently selected host account id when `cutId` is eligible for an onward hop. */
  onwardAccount?: (
    cutId: string,
    record: AgentSessionRecord | undefined,
    failedAccountId: string | undefined
  ) => string | undefined
  /** True while a failed continue's failing account is still selected and not recovered. */
  isSignedOutContinueBlocked?: (
    record: AgentSessionRecord,
    signedOutAt: number,
    failedAccountId: string | undefined,
    cutId: string,
    cause?: AutomaticSwitchOnwardCause
  ) => boolean
  terminal?: AutomaticSwitchTerminalAdapter
  /** Advances a blocked Codex host selection once for a real resume launch. */
  advanceBlockedSelectionForResume?(input: {
    transcriptPath: string
    activeHome: string
    sourceHome: string
  }): Promise<boolean>
  switch(
    request: HostAutomaticAccountSwitchRequest
  ): Promise<AutomaticAccountSwitchResult | undefined>
}
