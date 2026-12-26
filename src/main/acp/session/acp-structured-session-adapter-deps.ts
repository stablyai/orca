import type {
  AcpLaunchInvocationDeps,
  AcpStructuredLaunch
} from '../launch/acp-structured-launch-resolution'
import type { StructuredAgentSessionAtRestCommands } from '../../native-chat/agent-session-wire/options/structured-agent-session-at-rest-commands'
import type { StructuredAgentSessionChildWorkProducer } from '../../native-chat/agent-session-wire/observations/structured-agent-session-subagent-rows'
import type { StructuredAgentSessionLifecycleEvent } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AgentSessionJournalIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AcpDispatchSettlement } from '../turns/acp-turn-dispatch-contract'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { ConnectAcpAgent } from '../process/acp-structured-connection'
import type { AcpSharedServerPool } from '../shared-server/acp-shared-server-pool'
import type {
  AcpCliFreshnessTracker,
  AcpCliUpdateSubscription
} from '../launch/acp-launched-cli-freshness'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AgentChatPermissionChoice } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionUserNameExpectation } from '../../runtime/agent-session/records/agent-session-record-conversation-name'

// Grace begins at cancellation, before process close.
export const ACP_STOP_GRACE_MS = 4_000
export const ACP_OPTION_WRITE_TIMEOUT_MS = 30_000

export type AcpStructuredSessionAdapterDeps = {
  spec: AcpLaunchSpec
  textTaskLaunch?: AcpLaunchInvocationDeps
  atRestCommands?: StructuredAgentSessionAtRestCommands
  /** Sealed with the reservation's spawn token. */
  resolveLaunch: (input: {
    identity: AgentSessionJournalIdentity
    spawnToken: string
    /** Defaults to ask. */
    permissionMode?: AgentChatPermissionChoice
  }) => Promise<AcpStructuredLaunch>
  /** The same launch for a read that starts no child (a conversation copy): the agent's env, unsealed. */
  readLaunch: (identity: AgentSessionJournalIdentity) => Promise<AcpStructuredLaunch>
  /** Current host arguments before protocol-specific filtering; copies open through the CLI. */
  resolveLaunchArgs?: () => Promise<string[]> | string[]
  /** Protected by this host's instance lock. */
  dataDirectory: string
  connect: ConnectAcpAgent
  /** Optional shared server pool override (tests); production creates one when `spec.sharedServer`. */
  sharedServerPool?: AcpSharedServerPool
  /** Optional CLI freshness tracker override (tests); production creates one when `spec.restartOnCliUpgrade`. */
  cliFreshnessTracker?: AcpCliFreshnessTracker
  /** Subscription to host CLI update completions for invalidating cached executable stamps. */
  subscribeCliUpdates?: AcpCliUpdateSubscription
  /** The chat's running turn and its latest unanswered send, for a kept agent to carry on, and
   *  when the prompt it owes was sent. */
  keptWork?: (sessionId: string) => Promise<{
    turnId: string | null
    unansweredSendId: string | null
    unansweredSendIds?: readonly string[]
    sentAt?: number | null
  }>
  readProcessStartTime?: (pid: number) => Promise<number | null>
  /** Whether Orca's model catalog for the chat, listed by a fresh process, includes `model`. */
  freshlyListsModel?: (sessionId: string, model: string) => Promise<boolean>
  /** Whether `sessionId` currently holds an active orchestration worker dispatch. */
  hasActiveWorkerDispatch?: (sessionId: string) => boolean
  onEvent?: (event: StructuredAgentSessionLifecycleEvent) => void
  onTitleChanged?: (
    sessionId: string,
    name: string,
    options?: { explicitRename?: boolean; expectation?: AgentSessionUserNameExpectation }
  ) => Promise<boolean | void> | boolean | void
  /** Persisted last title per provider session so restarts ignore unchanged snapshots. */
  providerTitle?: {
    read: (sessionId: string, providerSessionId: string) => string | undefined
    write: (sessionId: string, providerSessionId: string, title: string) => Promise<void> | void
    readNameExpectation?: (sessionId: string) => AgentSessionUserNameExpectation | undefined
  }
  /** `producer` is the reporting child's sink for durable changes. */
  onChildWorkEvidence?: (
    sessionId: string,
    evidence: AgentChildWorkEvidence[],
    producer?: StructuredAgentSessionChildWorkProducer
  ) => void
  onDispatchSettledLate?: (settlement: { sessionId: string } & AcpDispatchSettlement) => void
  persistResumePoint?: (input: {
    sessionId: string
    fence: number
    handle: AgentSessionProviderHandle
  }) => Promise<void>
  logger?: StructuredAgentSessionLogger
  now?: () => number
  mintGeneration?: () => string
  mintLinkId?: () => string
  stopGraceMs?: number
  optionWriteTimeoutMs?: number
  isWindowsProcessStartTimeAvailable?: () => boolean
  /** Host background compaction gate; retires idle OpenCode 2.3.1+ children on toggle. */
  backgroundCompaction?: () => boolean
}
