import type { AgentSessionSubscribers } from '../publication/subscribers/structured-agent-session-subscribers'
import type { AgentSessionCreatePhaseRecorder } from '../../../observability/agent-session-instrumentation'
import type { StructuredAgentSessionAttachLock } from './structured-agent-session-attach-lock'
// What attaching needs from the host, named explicitly.
//
// Passing the host itself would let this quietly grow new dependencies; an explicit context makes
// each one a deliberate addition and keeps the orchestration testable without constructing a host.

import type { AgentSessionTurnActivity } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionWireRefusal } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChildIdentity
} from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionHostRuntimeState } from '../host/structured-agent-session-host-runtime-state'
import type { StructuredAgentSessionLifetimeContext } from '../termination/structured-agent-session-host-lifetime'
import type { StructuredAgentSessionTaskQueue } from '../host/structured-agent-session-task-queue'
import type { StructuredAgentSessionConversationOpenOptions } from '../host/structured-agent-session-conversation-open'
import type { StructuredAgentSessionConversations } from '../host/structured-agent-session-conversations'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { StructuredAgentRegistry } from '../providers/structured-agent-registry'
import type { StructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionStartupAttempt } from '../startup/structured-agent-session-startup-attempt-contract'
import type { StructuredAgentSessionStartupProgress } from '../startup/structured-agent-session-startup-tracking'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { TranscriptPreparationOptions } from './structured-agent-session-claude-adoption'
import type {
  AgentSessionAttachAuthority,
  AgentSessionAttachParams,
  AttachedJournal,
  reserveRequestFor
} from './structured-agent-session-attach'

export type AttachedOwner = 'acquired' | 'kept' | 'none'

export type AttachFlowInput = {
  store: AgentSessionRecordStore
  snapshotStorage: TranscriptPreparationOptions['snapshotStorage']
  adapter: StructuredAgentSessionAdapter
  agents: Pick<StructuredAgentRegistry, 'definition'>
  logger: StructuredAgentSessionLogger
  authority: AgentSessionAttachAuthority
  callerKey: string
  telemetryCaller?: () => string | undefined
  params: AgentSessionAttachParams
  now: () => number
  recordPhase?: AgentSessionCreatePhaseRecorder
  /** Stop/close cancellation must not wait behind acquisition. */
  acquireSignal?: AbortSignal
  resolveClaudeLaunchEnvironment?: () => Promise<Record<string, string>>
  /** Absent means the caller already holds serialization. */
  lock?: StructuredAgentSessionAttachLock
  /** Transient catalog used to validate new-chat choices. */
  models?: Parameters<typeof reserveRequestFor>[0]['models']
  startupAttemptId?: string
  /** Mint before acquisition so spawn callbacks identify the same registered attempt. */
  onStartupAttempt?: (
    attempt: StructuredAgentSessionStartupAttempt
  ) => StructuredAgentSessionStartupProgress
  startupOptions?: Readonly<Record<string, string>>
  launchPermissionMode?: (
    record: AgentSessionRecord
  ) => Promise<AgentChatPermissionChoice | undefined>
  /** Publish journal before new-owner sends; distinguish newly starting, retained live and resting owners. */
  onAttached: (
    attached: AttachedJournal,
    acquisitionGeneration: string | null,
    owner: AttachedOwner,
    /** The account the spawned child launched under, as far as its adapter reports one. */
    launched: { accountHome?: AgentSessionAccountHome; accountKey?: string }
  ) => Promise<void> | void
  /** Wait outside commits for sink drains/provider reads. */
  beforePublish?: (owner: AttachedOwner) => Promise<void>
  /** Commit outcome before indexing the child as session-owned. */
  onPublish?: (attached: AttachedJournal, recordOutcome: () => Promise<void>) => Promise<void>
  eventSink?: StructuredAgentSessionEventSink
  /** Prevent acquisition-window events from reaching superseded journals. */
  onAcquiring?: () => Promise<void> | void
  /** Refuses the spawn while a terminal may still be writing the record's conversation. */
  assertNoTerminalWriter?: (record: AgentSessionRecord) => Promise<void>
  /** Settles writes already captured by the superseded journal before opening another. */
  beforeJournalOpen?: () => Promise<void> | void
  /** Adopt the conversation’s journal; attach never owns its open. */
  openConversation: (record: AgentSessionRecord) => Promise<AgentSessionJournal>
  /** Report release failure cause and whether provider-root exit was observed. */
  onAcquisitionReleased?: (cause: unknown, verdict: { rootGone: boolean }) => void
  /** Provider words stay host-side, outside refusals. */
  onAcquisitionFailed?: (error: unknown) => void
}

export type StructuredAgentSessionAttachContext = {
  deps: StructuredAgentSessionHostDeps
  runtimeState: StructuredAgentSessionHostRuntimeState
  sessions: Map<string, StructuredAgentSessionHostSession> &
    Pick<StructuredAgentSessionConversations, 'observeSettledTurns' | 'snapshotSource'>
  subscribers: Pick<
    AgentSessionSubscribers,
    'publishLiveText' | 'promptSuggestions' | 'liveTextReaders'
  > & {
    snapshot: (sessionId: string, journal: AgentSessionJournal, fence: number) => void
    publish: (
      sessionId: string,
      journal: AgentSessionJournal,
      activity?: AgentSessionTurnActivity | null
    ) => void
  }
  tasks: StructuredAgentSessionTaskQueue
  reconcileLeases: (sessionId: string) => Promise<AgentSessionWireRefusal | null>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  now: () => number
  publishStatus: (sessionId: string) => void
  openProviderChild?: (
    sessionId: string,
    child: StructuredAgentSessionProviderChildIdentity
  ) => void
  generationEnded?: StructuredAgentSessionLifetimeContext['generationEnded']
  /** Route joined Stop exits through the single child-exit handler. */
  endExitedChild: StructuredAgentSessionLifetimeContext['endExitedChild']
  wakeDelivery?: StructuredAgentSessionLifetimeContext['wakeDelivery']
  /** Reopen the conversation-owned journal when needed. */
  openConversation: (
    sessionId: string,
    options?: StructuredAgentSessionConversationOpenOptions
  ) => Promise<StructuredAgentSessionHostSession | null>
}

export type StructuredAgentSessionAttachOptions = {
  hostLaunchDirectory?: string
  /** The saved list a new chat's options are admitted against, for the folder its picker read. */
  catalogModels?: AttachFlowInput['models']
  recordPhase?: AgentSessionCreatePhaseRecorder
  onAcquisitionFailed?: AttachFlowInput['onAcquisitionFailed']
  /** The queued message a start is for; see `StructuredAgentSessionProviderChild.startedFor`. */
  startedFor?: string
  telemetryCallerKey?: string
  startupOptions?: Readonly<Record<string, string>>
  /** A close, an admitted Stop or quit aborted this attach: its refusal is that abort's. */
  onAborted?: () => void
  /** The startup limit aborted this attach's acquire: it failed, nobody stopped it. */
  onStartupExpired?: () => void
  /** An agent start's: its steps run outside the session's serialize and commit under it. */
  lock?: StructuredAgentSessionAttachLock
  startupAttemptId?: string
  /** The attach made its child the session's. */
  onPublished?: () => void
}
