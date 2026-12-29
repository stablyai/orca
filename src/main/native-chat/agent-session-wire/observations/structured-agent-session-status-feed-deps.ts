import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '#shared/remote-runtime/remote-runtime-memory-limits'
import type { HostUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-chain'
import type { AccountSwitchHold } from '../recovery/structured-agent-session-switch-verdicts'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { JournalWriterCommit } from '../../agent-session-journal/writing/journal-writer-changes'
import type { JournalObserverResult } from '../../agent-session-journal/status/journal-observer-read'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import type {
  StructuredChatNamingFailure,
  StructuredAgentSessionEndedChild,
  StructuredAgentSessionProviderChild,
  QuietTurnEnd
} from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { StructuredAgentSessionChildWorkProducer } from './structured-agent-session-subagent-rows'
import type { StructuredAgentSessionStatusObserverOptions } from './structured-agent-session-status-observation'
import type { StructuredAgentSessionStatusSink } from './structured-agent-session-status-ownership'
import { structuredSummaryConversationNaming } from './structured-agent-session-status-summary'

export type StatusFeedSession = {
  lastPlanWrite?: JournalWriterCommit['planWrite']
  journal: AgentSessionJournal | SqlAgentSessionJournal
  params: {
    location: AgentSessionConversationView['location']
    provider: AgentSessionConversationView['provider']
  }
  child?: Pick<
    StructuredAgentSessionProviderChild,
    'phase' | 'generation' | 'fence' | 'heldSends'
  > | null
  lastEndedChild?: Pick<StructuredAgentSessionEndedChild, 'fence' | 'rootGone' | 'cause'>
  operationalRevision?: number
  restartResume?: AgentSessionStatusSummary['restartResume']
}

export type StructuredAgentSessionStatusFeedDeps = {
  sessions: ReadonlyMap<string, StatusFeedSession>
  starting?: (sessionId: string) => boolean
  /** The agent's live activity says it is compacting. */
  compacting?: (sessionId: string) => boolean
  getConversation: (sessionId: string) => AgentSessionConversationView | null
  listConversations?: () => AgentSessionConversationView[]
  /** Reading a closed chat reopens it; true keeps its existing row updating but adds no new one. */
  rowRetired?: (sessionId: string) => boolean
  /** Absent means no replaced runtime. */
  replacedRuntime?: (sessionId: string) => { fence: number } | undefined
  /** See `StructuredAgentSessionHostDeps.quietTurnEnd`. */
  quietTurnEnd?: QuietTurnEnd
  /** See `StructuredAgentSessionHostDeps.isBotHome`. */
  isBotHome?: (workspaceId: string) => boolean
  readUsageLimitContinue?: (
    id: string,
    cut: HostUsageLimitCut | null
  ) => AgentSessionStatusSummary['usageLimitContinue']
  /** True while automatic account switching holds a usage-limit end (pending or moved). */
  /** `quiet`: held like `pending`, with no switch to announce (moved already, or no other account). */
  switchHoldsEnd?: (id: string, cut: HostUsageLimitCut | null) => AccountSwitchHold
  /** Absent: the running child applies the mode it launched with. */
  runningPermissionMode?: (sessionId: string) => string | undefined
  now: () => number
  /** Observer/sink failure must not block subscriber events. */
  logger: StructuredAgentSessionLogger
  /** Observe even without subscribers; replay distinguishes restore/projection from fresh journal events. */
  onStatusChanged?: (
    summary: AgentSessionStatusSummary,
    options: StructuredAgentSessionStatusObserverOptions
  ) => void
  onPublished?: (summary: AgentSessionStatusSummary) => void
  /** Resolve after host field initialization; read child records from the sink holding their parent row. */
  statusSink?: () => StructuredAgentSessionStatusSink | undefined
  /** Republish changed child records; producer identifies their write path. */
  onChildWorkChanged?: (
    sessionId: string,
    producer?: StructuredAgentSessionChildWorkProducer
  ) => void
  drainChildWork?: (sessionId?: string) => Promise<void>
  /** After a subject's children were forgotten (synchronously, cascade included). */
  onSubjectForgotten?: (sessionId: string) => void
  namingActiveSessionIds?: () => string[]
  namingFailure?: (sessionId: string) => StructuredChatNamingFailure | undefined
  onAgentStarted?: (sessionId: string) => void
}

export type StructuredAgentSessionStatusSubscriber = {
  id: string
  emit: (event: AgentSessionStatusEvent) => void
  rowsOnly?: true
  /** Which agents' sessions the reader is shown; a `removed` frame names only those. Absent: every agent. */
  readsAgent?: (agent: string) => boolean
}

/** A deleted chat's session and the agent it ran, for readers shown only some agents. */
export type RemovedStatusSession = { sessionId: string; agent: string }

export type StatusPublication = {
  summary: AgentSessionStatusSummary
  firstInputSubmissionKey: string | null
  /** The current work the published summary was read with; absent until a live read. */
  work?: JournalObserverResult['work']
}

// Reserve headroom for the JSON-RPC stream envelope and E2EE framing below the 4 MiB outbound cap.
export const STRUCTURED_STATUS_SNAPSHOT_MAX_BYTES =
  REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES - 64 * 1024

function namingSnapshotEntries(deps: StructuredAgentSessionStatusFeedDeps, sessionId?: string) {
  const record = sessionId === undefined ? null : deps.getConversation(sessionId)
  const records =
    sessionId === undefined ? (deps.listConversations?.() ?? []) : record ? [record] : []
  return records.map((entry) => ({
    sessionId: entry.sessionId,
    conversationName: entry.conversationName ?? null,
    agent: entry.provider,
    ...structuredSummaryConversationNaming(entry, deps.namingFailure?.(entry.sessionId))
  }))
}

/** Naming activity does not depend on any readable journal or retained summary. */
export function structuredAgentSessionNamingSnapshot(
  deps: StructuredAgentSessionStatusFeedDeps,
  sessionId?: string
): AgentSessionStatusEvent {
  const conversationNames = namingSnapshotEntries(deps, sessionId)
  return {
    type: 'snapshot',
    sessions: [],
    namingActiveSessionIds: deps.namingActiveSessionIds?.() ?? [],
    ...(conversationNames.length ? { conversationNames } : {})
  }
}

/** Split the initial naming snapshot across frames so each JSON payload stays within `maxBytes`. */
export function structuredAgentSessionNamingSnapshots(
  deps: StructuredAgentSessionStatusFeedDeps,
  maxBytes = STRUCTURED_STATUS_SNAPSHOT_MAX_BYTES
): AgentSessionStatusEvent[] {
  const baseEvent: Extract<AgentSessionStatusEvent, { type: 'snapshot' }> = {
    type: 'snapshot',
    sessions: [],
    namingActiveSessionIds: deps.namingActiveSessionIds?.() ?? []
  }
  const baseFrameBytes = Buffer.byteLength(JSON.stringify(baseEvent), 'utf8')
  if (baseFrameBytes > maxBytes) {
    deps.logger.warn('dropping oversized naming status snapshot base frame', {
      scope: 'status-snapshot',
      baseBytes: baseFrameBytes,
      maxBytes
    })
    return []
  }
  const conversationNames = namingSnapshotEntries(deps)
  if (conversationNames.length === 0) {
    return [baseEvent]
  }
  const baseBytes = Buffer.byteLength(
    JSON.stringify({ ...baseEvent, conversationNames: [] }),
    'utf8'
  )
  const chunks: AgentSessionStatusEvent[] = []
  let chunk: typeof conversationNames = []
  let chunkBytes = baseBytes
  for (const entry of conversationNames) {
    const entryBytes = Buffer.byteLength(JSON.stringify(entry), 'utf8')
    if (baseBytes + entryBytes > maxBytes) {
      deps.logger.warn('dropping oversized conversation name from status snapshot', {
        scope: 'status-snapshot',
        sessionId: entry.sessionId,
        entryBytes,
        maxBytes
      })
      continue
    }
    if (chunk.length > 0 && chunkBytes + 1 + entryBytes > maxBytes) {
      chunks.push({ ...baseEvent, conversationNames: chunk })
      chunk = []
      chunkBytes = baseBytes
    }
    chunk.push(entry)
    chunkBytes += (chunk.length === 1 ? 0 : 1) + entryBytes
  }
  if (chunk.length > 0) {
    chunks.push({ ...baseEvent, conversationNames: chunk })
  }
  return chunks.length > 0 ? chunks : [baseEvent]
}

export function emitNamingSnapshot(
  deps: StructuredAgentSessionStatusFeedDeps,
  emit: (event: AgentSessionStatusEvent) => void,
  sessionId?: string
): void {
  if (sessionId !== undefined) {
    emit(structuredAgentSessionNamingSnapshot(deps, sessionId))
    return
  }
  for (const snapshot of structuredAgentSessionNamingSnapshots(deps)) {
    emit(snapshot)
  }
}

/** Activity observers remain separate from descriptive provider reports. */
export function notifyStructuredStatusObservers(
  deps: StructuredAgentSessionStatusFeedDeps,
  summary: AgentSessionStatusSummary,
  previous: AgentSessionStatusSummary | undefined,
  options: StructuredAgentSessionStatusObserverOptions & { reportOnly: boolean }
): void {
  if (summary.hostExecutionPhase === 'ready' && previous?.hostExecutionPhase !== 'ready') {
    deps.onAgentStarted?.(summary.sessionId)
  }
  const { reportOnly, ...observation } = options
  if (reportOnly) {
    return
  }
  try {
    deps.onStatusChanged?.(summary, { ...observation, previousStatus: previous?.status })
  } catch (error) {
    deps.logger.warn('status observer failed', {
      scope: 'status-observer',
      sessionId: summary.sessionId,
      error
    })
  }
}

export function notifyStructuredStatusPublication(
  deps: StructuredAgentSessionStatusFeedDeps,
  summary: AgentSessionStatusSummary
): void {
  try {
    deps.onPublished?.(summary)
  } catch (error) {
    deps.logger.warn('saving chat status failed', {
      scope: 'saved-status',
      sessionId: summary.sessionId,
      error
    })
  }
}
