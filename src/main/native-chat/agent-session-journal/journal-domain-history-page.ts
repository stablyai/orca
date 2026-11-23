import { boundedFrameItem } from '../agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { settleJournalLazyOutputs } from './journal-stored-output'
import {
  agentJournalItemForWire,
  CLIENT_HISTORY_READER
} from '../agent-session-wire/publication/history/agent-session-item-wire-form'
import type Database from '../../sqlite/sync-database'
import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  type AgentSessionHistoryPage,
  type AgentSessionHistoryRequest,
  type AgentSessionHistoryResult
} from '../../../shared/agent-session/agent-session-wire'
import type {
  AgentJournalSnapshot,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  BOUNDED_FRAME_CONTENT_BUDGET_BYTES,
  oversizedHistoryItem,
  resolveHistoryLimit,
  type HistoryReader,
  type HistoryItemForm
} from '../agent-session-wire/publication/history/agent-session-history-page-bounds'
import { buildAgentSessionHistoryPage } from '../agent-session-wire/publication/history/agent-session-history-page-result'
import {
  queuedImageSubmissionPresenter,
  unchangedQueuedImageSubmission,
  type QueuedImageHistoryPolicy
} from '../agent-session-wire/publication/history/agent-session-queued-image-reader'
import { JournalSqlScope } from './journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlWork } from './journal-sql-work-read'
import type { JournalSqlWorkRead, JournalSqlWorkResult } from './journal-work-read'
import { sameJournalCursor } from './replay/journal-cursor'
import { readJournalDomainSourceHeaders } from './journal-domain-source-items'
import { readJournalDomainAcceptedSendUnopened } from './journal-domain-accepted-unopened'
import { readJournalDomainHistoryHead } from './journal-domain-history-head'
import {
  latestTurnItem,
  readJournalDomainForwardHistory,
  readJournalDomainHistorySnapshot,
  itemSubmissions
} from './journal-domain-history-after'
import { readJournalDomainHistoryRoster } from './journal-domain-history-roster'
import { formJournalDomainHistoryGroups } from './journal-domain-history-groups'
import {
  admitJournalDomainHistoryGroups,
  readJournalDomainHistoryEnvelope,
  journalDomainSequenceGroups,
  selectJournalDomainHistoryWindow
} from './journal-domain-history-window'
import {
  journalAgentReadFrameFields,
  journalItemsOlderThan,
  sourcesOlderThan,
  type JournalAgentReadAsk,
  type JournalAgentReadExtent
} from './journal-domain-agent-read'

export type JournalDomainHistoryRequest = Omit<AgentSessionHistoryRequest, 'direction'> & {
  direction: AgentSessionHistoryRequest['direction'] | 'hydrate'
  fence?: number
  scope?: 'every-agent' | 'own-agent'
  rowReplay?: boolean
  /** Also answer whether an accepted send has no turn yet, in the page's snapshot. */
  acceptedUnopened?: true
  reader?: {
    form: 'client' | 'bounded'
    budgetBytes?: number
    queuedImages?: QueuedImageHistoryPolicy
  }
  /** Main-internal: never on the history wire. */
  agentRead?: JournalAgentReadAsk
}

export type JournalDomainHistoryHead = {
  sessionId: string
  epoch: string
  /** Public context identity of the physical epoch. */
  cursor: AgentJournalSnapshot['cursor']
  retainedSequence: number
}

type HistoryReaderForm = Pick<HistoryReader, 'form' | 'budgetBytes'> & {
  presentSubmission?: (send: AgentJournalSubmission) => AgentJournalSubmission
}

/** Work answered in the page's own snapshot; `unlessAt` keeps a caller's answer at that snapshot. */
export type JournalDomainHistoryWork = {
  read: JournalSqlWorkRead
  unlessAt?: Pick<JournalSqlWorkResult, 'cursor' | 'physicalCursor'>
}

export type JournalDomainHistoryFrame = {
  result: AgentSessionHistoryResult
  work?: JournalSqlWorkResult
  acceptedUnopened?: boolean
  agentRead?: JournalAgentReadExtent
}

export function readJournalDomainHistoryPage(
  db: Database.Database,
  request: JournalDomainHistoryRequest,
  reader?: HistoryReaderForm
): AgentSessionHistoryResult {
  return readJournalDomainHistoryFrame(db, request, undefined, reader).result
}

/** The caller owns a readonly connection; head, headers, bodies, any reset and work share one snapshot. */
export function readJournalDomainHistoryFrame(
  db: Database.Database,
  request: JournalDomainHistoryRequest,
  work?: JournalDomainHistoryWork,
  reader: HistoryReaderForm = request.reader?.form === 'bounded'
    ? {
        form: (item) => boundedFrameItem(agentJournalItemForWire(item)),
        budgetBytes: request.reader.budgetBytes ?? BOUNDED_FRAME_CONTENT_BUDGET_BYTES
      }
    : {
        ...CLIENT_HISTORY_READER,
        budgetBytes: request.reader?.budgetBytes ?? CLIENT_HISTORY_READER.budgetBytes
      }
): JournalDomainHistoryFrame {
  db.exec('BEGIN')
  try {
    const head = readJournalDomainHistoryHead(db, request.sessionId)
    const result = readHistory(db, head, request, {
      ...reader,
      ...(request.reader?.queuedImages
        ? { presentSubmission: queuedImageSubmissionPresenter(request.reader.queuedImages) }
        : {})
    })
    const physicalCursor = { epoch: head.epoch, sequence: head.cursor.sequence }
    const answered =
      work &&
      !(
        work.unlessAt &&
        sameJournalCursor(work.unlessAt.cursor, head.cursor) &&
        sameJournalCursor(work.unlessAt.physicalCursor, physicalCursor)
      )
        ? readJournalSqlWork(
            new JournalSqlStatusContext(
              new JournalSqlScope(db, request.sessionId, head.epoch),
              work.read.operation.kind === 'state' || work.read.operation.kind === 'input'
                ? work.read.operation.kind
                : undefined
            ),
            work.read
          )
        : undefined
    const acceptedUnopened = request.acceptedUnopened
      ? readJournalDomainAcceptedSendUnopened(
          new JournalSqlScope(db, request.sessionId, head.epoch),
          latestTurnItem(db, head)?.sequence ?? -1
        )
      : undefined
    const agentRead = journalAgentReadFrameFields(db, head, request.agentRead, result.page.items)
    settleJournalLazyOutputs([result, answered, acceptedUnopened])
    db.exec('COMMIT')
    return {
      result,
      ...(answered ? { work: answered } : {}),
      ...(acceptedUnopened === undefined ? {} : { acceptedUnopened }),
      ...agentRead
    }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function readHistory(
  db: Database.Database,
  head: JournalDomainHistoryHead,
  request: JournalDomainHistoryRequest,
  reader: HistoryReaderForm
): AgentSessionHistoryResult {
  const reset = (
    reason: Extract<AgentSessionHistoryResult, { ok: false }>['reset']
  ): AgentSessionHistoryResult => ({
    ok: false,
    reset: reason,
    page: historyPage(
      db,
      head,
      { ...request, direction: 'hydrate', fence: undefined, scope: 'every-agent' },
      reader
    )
  })
  if (request.direction === 'after') {
    return readJournalDomainForwardHistory(
      db,
      head,
      request.cursor,
      resolveHistoryLimit(request.limit),
      reader,
      latestTurnItem(db, head),
      (ids, forms, states, ordinals, orderedIds) =>
        readJournalDomainHistorySnapshot(
          db,
          head,
          ids,
          queuedImageSourceIds(request),
          reader.presentSubmission,
          forms,
          states,
          ordinals,
          orderedIds
        ),
      reset,
      request.reader?.queuedImages,
      reader.form === CLIENT_HISTORY_READER.form &&
        (reader.presentSubmission === undefined ||
          reader.presentSubmission === unchangedQueuedImageSubmission)
    )
  }
  const cursor = request.direction === 'before' ? request.cursor : undefined
  if (cursor && cursor.epoch !== head.cursor.epoch) {
    return reset('epoch_changed')
  }
  if (cursor && cursor.sequence > head.cursor.sequence) {
    return reset('cursor_ahead')
  }
  return { ok: true, page: historyPage(db, head, request, reader) }
}

function historyPage(
  db: Database.Database,
  head: JournalDomainHistoryHead,
  request: JournalDomainHistoryRequest,
  reader: HistoryReaderForm
): AgentSessionHistoryPage {
  const prefix = [head.sessionId, head.epoch] as const
  const cursor = request.direction === 'before' ? request.cursor : undefined
  // A full position can split a sequence group: its sequence stays in reach, its newer items don't.
  const olderThan = cursor ? request.agentRead?.olderThan : undefined
  const end = olderThan ? olderThan.sequence + 1 : (cursor?.sequence ?? Number.MAX_SAFE_INTEGER)
  const where = `session_id=? AND epoch=? AND hidden=0${request.scope === 'own-agent' ? ' AND root=1' : ''}${olderThan ? ` AND ${journalItemsOlderThan(olderThan)}` : ''}`
  const limit =
    request.direction === 'hydrate'
      ? AGENT_SESSION_HISTORY_MAX_LIMIT
      : resolveHistoryLimit(request.limit)
  const sourceWindow = (window: Parameters<typeof readJournalDomainSourceHeaders>[2]) =>
    readJournalDomainSourceHeaders(
      new JournalSqlScope(db, ...prefix),
      queuedImageSourceIds(request) ?? [],
      { ...window, own: request.scope === 'own-agent' }
    )
  let sources = sourceWindow({ before: end, limit: 2 * limit })
  if (sources.length === 2 * limit) {
    const boundary = sources.at(-1)!.sequence
    sources = [
      ...sources.filter((source) => source.sequence > boundary),
      ...sourceWindow({ before: boundary + 1, from: boundary })
    ]
  }
  const older = olderThan ? sourcesOlderThan(sources, olderThan) : sources
  const window = selectJournalDomainHistoryWindow(db, where, prefix, end, limit, older)
  const forms = new Map<string, HistoryItemForm>()
  const admitted = request.reader?.queuedImages
    ? { groups: [...journalDomainSequenceGroups(window)], oversized: false }
    : admitJournalDomainHistoryGroups(window, reader.budgetBytes, db, head, forms)
  const { groups, submissions } = admitted.oversized
    ? {
        groups: [
          admitted.groups[0]!.map((header) =>
            oversizedHistoryItem(readJournalDomainHistoryEnvelope(db, prefix, header.itemId))
          )
        ],
        submissions: itemSubmissions(
          db,
          head,
          admitted.groups[0]!.map((header) => header.itemId)
        )
      }
    : formJournalDomainHistoryGroups(db, head, admitted.groups, reader, forms)
  const items = groups.toReversed().flat()
  const oldest = items[0]?.sequence ?? end
  const turn = latestTurnItem(db, head)
  return buildAgentSessionHistoryPage({
    snapshot: {
      sessionId: head.sessionId,
      cursor: head.cursor,
      items: turn ? [turn] : [],
      submissions
    },
    direction: request.direction === 'hydrate' ? 'tail' : request.direction,
    items,
    hasOlder:
      !!db
        .prepare(`SELECT 1 FROM journal_items WHERE ${where} AND sequence<? LIMIT 1`)
        .get(...prefix, oldest) || sourceWindow({ before: oldest, limit: 1 }).length > 0,
    hasNewer:
      cursor !== undefined &&
      (!!db
        .prepare(`SELECT 1 FROM journal_items WHERE ${where} AND sequence>=? LIMIT 1`)
        .get(...prefix, end) ||
        sourceWindow({ from: end, limit: 1 }).length > 0),
    fallbackCursor: cursor ?? { epoch: head.cursor.epoch, sequence: 0 },
    nextCursor: items[0] ? { epoch: head.cursor.epoch, sequence: items[0].sequence } : undefined,
    fence: request.fence,
    subagentRoster: readJournalDomainHistoryRoster(db, prefix, items)
  })
}

function queuedImageSourceIds(request: JournalDomainHistoryRequest): string[] | undefined {
  return request.reader?.queuedImages?.ids.filter(([, active]) => active).map(([id]) => id)
}
