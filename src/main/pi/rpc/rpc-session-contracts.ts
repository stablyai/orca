import type {
  StructuredAgentSessionLifecycleEvent,
  AgentSessionDispatchOutcome
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type {
  JsonlRpcAgentConnection,
  JsonlRpcAgentConnectionOptions
} from '../../jsonl-rpc/agent-connection'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import type { JsonlRpcRequestOptions } from '../../jsonl-rpc/peer-oversized-record'
import type { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import type { PiHistoryCaptureDeps } from './history/rpc-history-capture'
import type { PiRpcModel } from './options/rpc-model-schema'
import type { PiRpcState } from './rpc-protocol'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import type { StructuredAgentSessionChildWorkProducer } from '../../native-chat/agent-session-wire/observations/structured-agent-session-subagent-rows'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'

export type PiRpcTurnDeps = {
  lane: JsonlRpcTimelineLane
  generation: string
  send: (frame: JsonlRpcRecord) => Promise<void>
  rootExited?: () => boolean
  request: (
    cmd: string,
    params?: Record<string, unknown>,
    opts?: JsonlRpcRequestOptions
  ) => Promise<unknown>
  settled: (id: string, outcome: AgentSessionDispatchOutcome) => void
  accepting?: (id: string, opener: boolean) => void
  idle: () => void
  claimHistory?: () => void
  showsIdleRow: () => boolean
  failed: (error: Error) => void
  diagnostic?: (error: unknown) => void
  prepareStateObservation?: () => (state: PiRpcState) => void
  /** Pi's agent dir, whose auth.json lists the credentials /login saved. */
  accountDir?: string
  onModelInForce?: (model: PiRpcModel | undefined) => void
  onStateObserved?: (state: PiRpcState) => void
  onUsageObserved?: (usedTokens: number, activeTurnId: string | undefined) => void
  onCompactionStart?: () => void
  onCompactionEnd?: () => void
  onInterrupt?: () => void
  reattached?: boolean
  endedReplay?: boolean
  replaying?: () => boolean
  /** A completed tool call, for MCP App capture after its journal row is written. */
  onToolEnd?: (call: {
    toolCallId: string
    name: string
    input: unknown
    result: unknown
    body: AgentJournalItemBody
  }) => void
}

export type PiRpcKeptWork = {
  turnId: string | null
  turnItemId: string | null
  userItemId: string | null
  startedAt: number | null
}

export type PiRpcConnection = Pick<
  JsonlRpcAgentConnection,
  | 'request'
  | 'send'
  | 'close'
  | 'pauseReading'
  | 'resumeReading'
  | 'pid'
  | 'closed'
  | 'rootVerdict'
  | 'processless'
  | 'spawnAbsence'
  | 'lastCloseResult'
  | 'onExit'
> &
  Partial<Pick<JsonlRpcAgentConnection, 'spawned' | 'outcomeLost' | 'requestIdPrefix'>>
export type PiRpcSessionDeps = PiHistoryCaptureDeps & {
  openConnection?: (
    launch: ProviderProcessLaunch,
    handlers: JsonlRpcAgentConnectionOptions
  ) => PiRpcConnection
  keptWork?: (sessionId: string) => Promise<PiRpcKeptWork | null>
  onLifecycle: (event: StructuredAgentSessionLifecycleEvent) => void
  onSettled: (input: {
    sessionId: string
    clientMessageId: string
    fence: number
    outcome: AgentSessionDispatchOutcome
  }) => void
  onChildWorkEvidence?: (
    sessionId: string,
    evidence: AgentChildWorkEvidence[],
    producer?: StructuredAgentSessionChildWorkProducer
  ) => void
  backgroundCompaction?: () => boolean
  copyUnsupportedModels?: Set<string>
  logger: StructuredAgentSessionLogger
}
