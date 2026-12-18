import type Database from '../../sqlite/sync-database'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  historyContentBytes,
  INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES,
  oversizedHistoryItem,
  submissionBytesByItemId,
  type HistoryReader,
  type HistoryItemForm
} from '../agent-session-wire/publication/history/agent-session-history-page-bounds'
import { JournalSqlScope } from './journal-sql-scope'
import {
  isJournalDomainSourceHeader,
  readJournalDomainSourceBody
} from './journal-domain-source-items'
import { readJournalDomainClientItems } from './journal-domain-item-presentation'
import { readJournalDomainStopStates } from './journal-domain-item-display'
import { itemSubmissions } from './journal-domain-history-after'
import type { JournalDomainHistoryHead } from './journal-domain-history-page'
import { CLIENT_HISTORY_READER } from '../agent-session-wire/publication/history/agent-session-item-wire-form'
import {
  admitJournalDomainHistoryGroups,
  journalDomainSequenceGroups,
  minJournalDomainHistoryItemBytes,
  type JournalDomainHistoryHeader
} from './journal-domain-history-window'

type HistoryReaderForm = Pick<HistoryReader, 'form' | 'budgetBytes'> & {
  presentSubmission?: (send: AgentJournalSubmission) => AgentJournalSubmission
}

const STREAM_GROUP_CHUNK = 32

const groupMinBytes = (group: readonly JournalDomainHistoryHeader[], bounded: boolean): number =>
  group.reduce((sum, header) => sum + minJournalDomainHistoryItemBytes(header, bounded), 0)

/** Form only positional candidates through the first exact non-fitting sequence group. */
export function formJournalDomainHistoryGroups(
  db: Database.Database,
  head: JournalDomainHistoryHead,
  groups: readonly JournalDomainHistoryHeader[][],
  reader: HistoryReaderForm,
  forms: Map<string, HistoryItemForm>,
  maxItemBytes = reader.budgetBytes,
  streamGroups = false
): { groups: AgentJournalRenderItem[][]; submissions: AgentJournalSubmission[] } {
  const kept: AgentJournalRenderItem[][] = []
  const submissions: AgentJournalSubmission[] = []
  const ordinals = new Map<string, number>()
  const byItem = new Map<string, AgentJournalSubmission[]>()
  const ids = groups.flatMap((group) => group.map((header) => header.itemId))
  const states = readJournalDomainStopStates(
    db,
    head,
    groups.flatMap((group) =>
      group
        .filter((header) => header.bytes === null && !forms.has(header.itemId))
        .map((header) => header.itemId)
    )
  )
  let bodies =
    reader.presentSubmission || streamGroups
      ? undefined
      : new Map(
          readJournalDomainClientItems(db, head, ids, forms, states).map((item) => [
            item.itemId,
            item
          ])
        )
  if (bodies) {
    itemSubmissions(db, head, ids, undefined, ordinals, byItem)
  }
  const bounded = reader.form !== CLIENT_HISTORY_READER.form
  let total = 0
  let chunkEnd = 0
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index]!
    if (kept.length > 0 && total >= reader.budgetBytes) {
      break
    }
    if (
      (reader.presentSubmission || streamGroups) &&
      kept.length > 0 &&
      total + groupMinBytes(group, bounded) > reader.budgetBytes
    ) {
      break
    }
    if (streamGroups && !reader.presentSubmission && index >= chunkEnd) {
      let chunkMin = groupMinBytes(group, bounded)
      let chunkRows = group.length
      chunkEnd = index + 1
      while (
        chunkEnd < groups.length &&
        total + chunkMin < reader.budgetBytes &&
        chunkRows + groups[chunkEnd]!.length <= STREAM_GROUP_CHUNK
      ) {
        const nextMin = groupMinBytes(groups[chunkEnd]!, bounded)
        if (total + chunkMin + nextMin > reader.budgetBytes) {
          break
        }
        chunkMin += nextMin
        chunkRows += groups[chunkEnd]!.length
        chunkEnd += 1
      }
      const chunkIds = groups
        .slice(index, chunkEnd)
        .flatMap((entry) => entry.map((header) => header.itemId))
      bodies = new Map(
        readJournalDomainClientItems(db, head, chunkIds, forms, states).map((item) => [
          item.itemId,
          item
        ])
      )
      itemSubmissions(db, head, chunkIds, undefined, ordinals, byItem)
    }
    const sends = bodies
      ? group.flatMap((header) => byItem.get(header.itemId) ?? [])
      : itemSubmissions(
          db,
          head,
          group.map((header) => header.itemId),
          reader.presentSubmission,
          ordinals
        )
    const selected =
      bodies ??
      new Map(
        readJournalDomainClientItems(
          db,
          head,
          group.map((header) => header.itemId),
          forms,
          states
        ).map((item) => [item.itemId, item])
      )
    const formed = group.map((header) =>
      reader.form(
        isJournalDomainSourceHeader(header)
          ? readJournalDomainSourceBody(new JournalSqlScope(db, head.sessionId, head.epoch), header)
          : selected.get(header.itemId)!
      )
    )
    const bytes = historyContentBytes(formed, [], submissionBytesByItemId(sends))
    if (kept.length > 0 && total + bytes > reader.budgetBytes) {
      break
    }
    kept.push(formed.map(({ item }) => (bytes > maxItemBytes ? oversizedHistoryItem(item) : item)))
    submissions.push(...sends)
    total += bytes
    if (total >= reader.budgetBytes) {
      break
    }
  }
  submissions.sort(
    (a, b) =>
      a.submittedAt - b.submittedAt ||
      ordinals.get(a.clientMessageId)! - ordinals.get(b.clientMessageId)!
  )
  return { groups: kept, submissions }
}

/** Admit sequence groups under the page budget and form them while preserving single-item limits. */
export function materializeJournalDomainHistoryGroups(
  db: Database.Database,
  head: JournalDomainHistoryHead,
  window: readonly JournalDomainHistoryHeader[],
  reader: HistoryReaderForm,
  options: { tailBudget: boolean; queuedImages: boolean; bounded?: boolean }
): { groups: AgentJournalRenderItem[][]; submissions: AgentJournalSubmission[] } {
  const budget = options.tailBudget
    ? Math.min(reader.budgetBytes, INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES)
    : reader.budgetBytes
  const pageReader: HistoryReaderForm =
    budget === reader.budgetBytes ? reader : { ...reader, budgetBytes: budget }
  const forms = new Map<string, HistoryItemForm>()
  const admitted =
    options.queuedImages || options.bounded
      ? { groups: [...journalDomainSequenceGroups(window)], oversized: false }
      : admitJournalDomainHistoryGroups(window, budget, db, head, forms, reader.budgetBytes)
  if (admitted.oversized) {
    const prefix = [head.sessionId, head.epoch] as const
    const firstIds = admitted.groups[0]!.map((header) => header.itemId)
    return {
      groups: [
        firstIds.map((id) => {
          const { item, metadata } = readJournalDomainHistoryEnvelope(db, prefix, id)
          return oversizedHistoryItem(item, metadata)
        })
      ],
      submissions: itemSubmissions(db, head, firstIds)
    }
  }
  return formJournalDomainHistoryGroups(
    db,
    head,
    admitted.groups,
    pageReader,
    forms,
    reader.budgetBytes,
    Boolean(options.bounded)
  )
}
/** An oversized group's placeholders keep each row's identity and placement, never its body. */
function readJournalDomainHistoryEnvelope(
  db: Database.Database,
  prefix: readonly [string, string],
  itemId: string
): {
  item: Omit<AgentJournalRenderItem, 'body'>
  metadata: { originalBytes: number; typedByOmitted: true }
} {
  const row = db
    .prepare(`SELECT placement_json AS envelope,revision,sequence,sequence_index,
      octet_length(payload_json) AS original_bytes FROM journal_items
      WHERE session_id=? AND epoch=? AND item_id=?`)
    .get(...prefix, itemId)!
  return {
    item: {
      ...JSON.parse(String(row.envelope)),
      revision: Number(row.revision),
      sequence: Number(row.sequence),
      sequenceIndex: Number(row.sequence_index)
    },
    metadata: {
      originalBytes: Number(row.original_bytes),
      typedByOmitted: true
    }
  }
}
