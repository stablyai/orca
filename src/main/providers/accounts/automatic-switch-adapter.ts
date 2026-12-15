import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentProviderSessionMetadata } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { RuntimePtyWorktreeRecord } from '../../runtime/terminal/records/runtime-terminal-state-records'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { AutomaticAccountSwitchSettings } from '../../../shared/settings/host-owned-settings'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { RecoveryTranscriptReader } from './account-recovery-history'
import type {
  AccountSwitchSettings,
  AutomaticAccountSwitchSkipReason,
  ManagedAccountLane
} from './automatic-switch-reason'

export type AutomaticAccountSwitchRequest = Omit<
  HostAutomaticAccountSwitchRequest,
  'hostId' | 'provider'
> & {
  provider: OrderedAccountProvider
}
export type AccountSwitchStatePatch = Pick<
  AutomaticAccountSwitchSettings,
  'accountCooldowns' | 'automaticAccountSwitchHandledCuts'
>
export type ManagedSwitchDeps = {
  lane: ManagedAccountLane
  settings: () => AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  rateLimits: Pick<RateLimitService, 'cachedAccountUsage'> | null
  markSignedOut?: (accountId: string, signedOutAt: number) => Promise<void> | void
  launchEnv: () => NodeJS.ProcessEnv
  launchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
  hostLaunchHome?: () => Promise<AgentSessionAccountHome | null>
  transcript: RecoveryTranscriptReader
  canPrepare: () => boolean
  select: (
    id: string,
    beforeCommit: (stillIdle: () => boolean) => void
  ) => Promise<{ activeAccountId: string | null } | undefined> | undefined
  now: () => number
}

export type AutomaticSwitchProvider = AgentSessionRecord['provider']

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
  /** Set when hopping onward from a switched-to account that failed sign-in on continue. */
  onward?: { accountId: string; signedOutAt: number }
}

export type HostAutomaticAccountSwitchRequest = {
  provider: AutomaticSwitchProvider
  hostId: string
  movePin?: (accountId: string, path: string, check: () => void) => Promise<AgentSessionRecord>
  cuts: readonly AutomaticAccountSwitchCut[]
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
  commitAtCut: <T>(cut: AutomaticAccountSwitchCut, run: () => Promise<T>) => Promise<T | undefined>
}

export type AutomaticAccountSwitchSkip = {
  cut: AutomaticAccountSwitchCut
  reason: AutomaticAccountSwitchSkipReason
  /** Present when an onward hop stopped on this signed-out account. */
  onwardFrom?: string
  hop?: number
  /** For `stays-on-profile`: the profile this chat keeps and the one new chats use. */
  profiles?: { from: string; to: string }
}

export type AutomaticAccountSwitchResult =
  | (AutomaticAccountSwitchCut & {
      movedFrom?: string
      movedTo?: string
      hop?: number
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
  noteOffHostLimit?(accountId: string | null, resetAt: number, now: number): void
  isAccountSpent?(
    accountId: string | null,
    cooldowns: Readonly<Record<string, number>> | undefined,
    now: number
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
  label: string
  after(): number
  idle(): boolean
  stateKey(now: number): string
  /** Display only: true when another saved account could take a limited chat over. */
  hasOtherAccount?: () => boolean
  holdsAcquire?: boolean
  /** Returns the currently selected host account id when `cutId` is eligible for an onward hop. */
  onwardAccount?: (
    cutId: string,
    record: AgentSessionRecord | undefined,
    failedAccountId: string | undefined
  ) => string | undefined
  /** True while a signed-out continue's failing account is still selected and not re-authenticated. */
  isSignedOutContinueBlocked?: (
    record: AgentSessionRecord,
    signedOutAt: number,
    failedAccountId: string | undefined,
    cutId: string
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
