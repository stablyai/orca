import type { ChildWorkFilter } from '../observations/structured-agent-session-open-child-work'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { UsageLimitContinueSendCut } from './structured-agent-session-usage-limit-send'
import type {
  MigratedUsageLimitCutRead,
  SwitchReset
} from './structured-agent-session-usage-limit-chain'
import type { UsageLimitAttributionBinding } from './structured-agent-session-usage-limit-relaunch'
import type { TargetAccount } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import type { StructuredAgentSessionHostDeps as HostDeps } from '../host/structured-agent-session-host-types'
import type {
  HostUnresponsiveCut,
  UnresponsiveCutTarget
} from '../../agent-session-journal/journal-sql-unresponsive-cut'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { sendStructuredAgentSessionTurn } from '../operations/structured-agent-session-host-mutations'
import type { UsageLimitCutReads } from './structured-agent-session-usage-limit-cold-cuts'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

export type ContinueStartReport = (
  result: 'turn_started' | 'not_continued' | 'failed_other' | 'start_unconfirmed'
) => void

export type UsageLimitContinueDeps = UsageLimitCutReads & {
  /** Read-only cold lookup that never promotes legacy conversions; used by background cleanup. */
  readMigratedSavedCut?: (
    id: string,
    options?: { signal?: AbortSignal }
  ) => Promise<MigratedUsageLimitCutRead>
  /** A move targets the currently selected account. Unchanged keeps ordinary delivery without a destination. */
  moveTarget?: (request: {
    record: AgentSessionRecord
    provider: 'claude' | 'codex'
    cut: UsageLimitContinueSendCut & SwitchReset
    binding: UsageLimitAttributionBinding
  }) => { kind: 'unchanged' } | { kind: 'wait' } | { kind: 'move'; target: TargetAccount }
  host: Pick<
    HostDeps,
    | 'usageLimitAutoContinue'
    | 'usageLimitProviderFallback'
    | 'logger'
    | 'launchAccountHome'
    | 'ephemeralSession'
    | 'isBotHome'
    | 'chatPaused'
  > & {
    adapter?: Pick<HostDeps['adapter'], 'usageLimitResetRead' | 'usageLimitWork'>
    store: Pick<
      AgentSessionRecordStore,
      | 'listVisibleSessionIds'
      | 'getRecord'
      | 'hostId'
      | 'isSessionTabVisible'
      | 'listBackgroundSessionIds'
      | 'isSessionInBackground'
      | 'cancelUsageLimitContinue'
      | 'clearUsageLimitContinueCancel'
    > &
      Partial<Pick<AgentSessionRecordStore, 'replaceSessionOptions'>>
  }
  serialize: <T>(id: string, run: () => Promise<T>) => Promise<T>
  /** Only outstanding task answers hold a quota switch, never historical settlement alone. */
  agentHasOpenWork?: (id: string, fence: number, quota: boolean) => Promise<boolean>
  send: (
    params: Parameters<typeof sendStructuredAgentSessionTurn>[2]
  ) => ReturnType<typeof sendStructuredAgentSessionTurn>
  publish: (id: string) => void
  /** The loaded chat's latest turn its agent could not run, crashed in, or lost to a busy provider;
   *  or the `target` send it never took, or the turn Orca stopped as hung. */
  readUnresponsiveCut?: (
    id: string,
    target?: UnresponsiveCutTarget
  ) => Promise<HostUnresponsiveCut | null>
  /** Whether the host can move the chat to `agent`; absent counts every agent as one it can. */
  canSwitchTo?: (record: AgentSessionRecord, agent: StructuredAgentId) => boolean
  /** Whether the agent switch of the taken send `clientMessageId` refused it after all. */
  moveRefused?: (id: string, clientMessageId: string) => Promise<boolean>
  /** Whether an agent took the send `clientMessageId`, so its switch committed, wherever the chat runs now. */
  moveTaken?: (id: string, clientMessageId: string) => Promise<boolean>
  /** Whether the journal holds the send `clientMessageId`; true when it can't be read. */
  moveSubmitted?: (id: string, clientMessageId: string) => Promise<boolean>
  /** Runs after the automatic continue `continueId` was accepted; never rejects. */
  resumeStoppedGoal?: (
    id: string,
    continueId: string,
    report?: ContinueStartReport
  ) => Promise<void>
  /** True while the chat is starting or running a turn; when set, caps the chats a sweep restarts.
   *  `filter` says which child work counts. */
  agentBusy?: (id: string, filter?: ChildWorkFilter) => boolean
  hasRunningCommands?: (id: string) => boolean
  /** True when the session already owns a live provider child (so continuing spawns no new process). */
  hasLiveAgent?: (id: string) => boolean
  /** True while the chat's WSL distro is stopped or its state unknown: Orca never starts one by itself. */
  distroAsleep?: (id: string) => Promise<boolean>
  now: () => number
}
