import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentProviderSessionMetadata } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type {
  ChatModelFallback,
  SharedModelFallback
} from '../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { RuntimePtyWorktreeRecord } from '../../runtime/terminal/records/runtime-terminal-state-records'
import type { AutomaticAccountSwitchSkipReason } from './automatic-switch-reason'

export type AutomaticSwitchProvider = AgentSessionRecord['provider']

export type AutomaticAccountSwitchCut = {
  id: string
  record: AgentSessionRecord
  cut: HostUsageLimitCut & { turnEndedAt: number }
  home: AgentSessionAccountHome
  launchedAccountId?: string
}

export type HostAutomaticAccountSwitchRequest = {
  provider: AutomaticSwitchProvider
  hostId: string
  cuts: readonly AutomaticAccountSwitchCut[]
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
  commitAtCut: <T>(cut: AutomaticAccountSwitchCut, run: () => Promise<T>) => Promise<T | undefined>
  /** Saves a chat's move to its fallback model or, with `end`, takes it back. False: not saved. */
  markModelFallback?: (
    cut: Pick<AutomaticAccountSwitchCut, 'id' | 'record'>,
    fallback: ChatModelFallback,
    end?: true
  ) => Promise<boolean>
}

export type AutomaticAccountSwitchSkip = {
  cut: AutomaticAccountSwitchCut
  reason: AutomaticAccountSwitchSkipReason
}

export type AutomaticAccountSwitchResult =
  | (AutomaticAccountSwitchCut & {
      movedTo?: string
      handled?: readonly AutomaticAccountSwitchCut[]
      /** No account had room for these chats' model, so they continue on `to`. */
      modelFallback?: SharedModelFallback<AutomaticAccountSwitchCut>
      skippedReasons?: readonly AutomaticAccountSwitchSkip[]
    })
  | { reasons: readonly AutomaticAccountSwitchSkip[] }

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
  limit?(row: AgentStatusIpcPayload, now: number): AutomaticSwitchTerminalLimit | null
  paneAccount(pane: AutomaticSwitchTerminalPane): string | null | undefined
  hostAccount(): string | null
  resumes: boolean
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
  holdsAcquire?: boolean
  /** True while a signed-out continue's failing account is still selected and not re-authenticated. */
  isSignedOutContinueBlocked?: (
    record: AgentSessionRecord,
    signedOutAt: number,
    failedAccountId: string | undefined,
    cutId: string
  ) => boolean
  terminal?: AutomaticSwitchTerminalAdapter
  switch(
    request: HostAutomaticAccountSwitchRequest
  ): Promise<AutomaticAccountSwitchResult | undefined>
}
