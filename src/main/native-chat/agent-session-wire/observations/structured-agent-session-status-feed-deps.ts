import type { HostUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-chain'
import type { AccountSwitchHold } from '../recovery/structured-agent-session-switch-verdicts'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type {
  AgentSessionChatPlaces,
  AgentSessionConversationName,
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

/** The chats a naming frame names, in its order, and its part of a reader's opening list. */
export type StructuredAgentSessionNamedChats = {
  records: readonly AgentSessionConversationView[]
  part?: AgentSessionChatPlaces['part']
}

export type StructuredAgentSessionStatusSubscriber = {
  id: string
  emit: (event: AgentSessionStatusEvent, naming?: StructuredAgentSessionNamedChats) => void
  rowsOnly?: true
  /** Awaited before each later part of the names, while `wanted`; absent: one turn of the event loop. */
  waitForRoom?: (wanted: () => boolean) => Promise<void>
  /** Which agents' sessions the reader is shown; a `removed` frame names only those. Absent: every agent. */
  readsAgent?: (agent: string) => boolean
  /** Sent where each saved chat lives, so also told when one starts. */
  readsPlaces?: boolean
}

/** A deleted chat's session and the agent it ran, for readers shown only some agents. */
export type RemovedStatusSession = { sessionId: string; agent: string }

export type StatusPublication = {
  summary: AgentSessionStatusSummary
  firstInputSubmissionKey: string | null
  /** The current work the published summary was read with; absent until a live read. */
  work?: JournalObserverResult['work']
}

/** About 0.5 MB of usual names. An installed phone copies every name it holds once per part, so parts are few. */
const NAMES_PER_PART = 3_000
/** Only failed renames, which carry an error text, reach this first; a paired connection refuses 4 MiB. */
const NAMES_PART_BYTES = 3 * 1024 * 1024

/** The most JSON one name can take: a code unit is at most three bytes, and the ids and keys fit in 256. */
function namingNoteMaxBytes(note: AgentSessionConversationName): number {
  const error = note.namingError ? Buffer.byteLength(JSON.stringify(note.namingError)) : 0
  return 256 + (note.conversationName?.length ?? 0) * 3 + error
}

/** The names of the chats `read` returns from `from` on, as many as fit one message, and where the next
 *  part starts. Naming activity does not depend on any readable journal or retained summary. */
export function structuredAgentSessionNamingPart(
  deps: StructuredAgentSessionStatusFeedDeps,
  count: number,
  read: (index: number) => AgentSessionConversationView | null,
  from = 0,
  /** For a reader that is also sent places: collects the records and counts their workspaces. */
  withPlaces: boolean | undefined = true
): { event: AgentSessionStatusEvent; naming: StructuredAgentSessionNamedChats; next: number } {
  const namingActiveSessionIds = deps.namingActiveSessionIds?.() ?? []
  const conversationNames: AgentSessionConversationName[] = []
  const records: AgentSessionConversationView[] = []
  const workspaces = new Set<string>()
  let bytes = JSON.stringify(namingActiveSessionIds).length
  let next = from
  // At least one chat whatever its size, so every part moves on.
  while (
    next < count &&
    next - from < NAMES_PER_PART &&
    (next === from || bytes < NAMES_PART_BYTES)
  ) {
    const record = read(next)
    next += 1
    if (record) {
      const note = {
        sessionId: record.sessionId,
        conversationName: record.conversationName ?? null,
        agent: record.provider,
        ...structuredSummaryConversationNaming(record, deps.namingFailure?.(record.sessionId))
      }
      conversationNames.push(note)
      bytes += namingNoteMaxBytes(note)
      if (withPlaces) {
        const { workspaceId } = record.location
        bytes += workspaces.has(workspaceId) ? 0 : workspaceId.length * 3
        workspaces.add(workspaceId)
        records.push(record)
      }
    }
  }
  const last = next === count
  const part = from === 0 ? (last ? 'only' : 'first') : last ? 'last' : 'middle'
  return {
    event: {
      type: 'snapshot',
      sessions: [],
      namingActiveSessionIds,
      ...(conversationNames.length ? { conversationNames } : {})
    },
    naming: { records, part },
    next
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
