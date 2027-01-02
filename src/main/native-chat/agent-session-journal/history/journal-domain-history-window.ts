import {
  AGENT_SESSION_HYDRATE_MAX_OWN_ROWS,
  AGENT_SESSION_HYDRATE_TARGET_TURNS
} from '#shared/agent-session/agent-session-wire'
import type Database from '../../../sqlite/sync-database'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import { MAX_JOURNAL_LIFECYCLE_BATCH_MUTATIONS } from '../durable-rows/journal-row-schema'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { JOURNAL_COMPRESSED_WIRE_VERSION } from '../items/journal-domain-item-wire'
import {
  HISTORY_PAGE_CONTENT_BUDGET_BYTES,
  type HistoryItemForm
} from '../../agent-session-wire/publication/history/agent-session-history-page-bounds'
import { BOUNDED_FRAME_ROW_BYTES } from '../../agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES } from '../../agent-session-wire/publication/history/agent-session-item-wire-form'
import { isStructuredAgentSessionStopNote } from '#shared/agent-session/view/structured-agent-session-stop-note-identity'
import {
  possibleShortenedDshSql,
  readJournalDomainClientForms
} from '../items/journal-domain-item-presentation'
import { readJournalDomainStopStates } from '../items/journal-domain-item-display'

export type JournalDomainHistoryHeader = {
  itemId: string
  sequence: number
  sequenceIndex: number
  ordinal: number
  own: boolean
  turnMarker?: boolean
  turnItemId?: string | null
  subagentGroupKey: string | null
  /** Stored size without body reads; retained sources still need exact reader-form admission. */
  bytes: number | null
  /** Stored wire/payload byte length (excluding submissions) for zero-body-read lower bounds. */
  itemBytes?: number
  submissionBytes?: number
  possibleDshRepair?: boolean
  /** Current uncompressed wire row without owner hydration; bounded form keeps raw bytes <= BOUNDED_FRAME_ROW_BYTES. */
  boundedExact?: boolean
}

type JournalDomainHistoryTurnTarget = { minTurnMarkers: number; maxOwnRows: number }

export const HYDRATE_HISTORY_TURN_TARGET: JournalDomainHistoryTurnTarget = {
  minTurnMarkers: AGENT_SESSION_HYDRATE_TARGET_TURNS,
  maxOwnRows: AGENT_SESSION_HYDRATE_MAX_OWN_ROWS
}

export const JOURNAL_DOMAIN_KNOWN_WIRE_SIZE_SQL = `(NOT ${possibleShortenedDshSql('item')} AND (item.wire_version=${AGENT_SESSION_ITEM_WIRE_VERSION} OR (item.wire_version=${JOURNAL_COMPRESSED_WIRE_VERSION} AND item.wire_bytes IS NOT NULL)))`

/** Requires the item alias; octet_length reads a stored length, never the payload. */
export const JOURNAL_DOMAIN_HISTORY_SUBMISSION_BYTES = `COALESCE((SELECT octet_length(attempt.payload_json) FROM journal_submission_attempts attempt
    WHERE attempt.session_id=item.session_id AND attempt.epoch=item.epoch
      AND attempt.item_id=item.item_id AND attempt.current=1), 0)`
export const JOURNAL_DOMAIN_HISTORY_ITEM_BYTES = `CASE WHEN ${JOURNAL_DOMAIN_KNOWN_WIRE_SIZE_SQL}
  THEN COALESCE(item.wire_bytes, octet_length(item.payload_json)) END
  + ${JOURNAL_DOMAIN_HISTORY_SUBMISSION_BYTES}`

/** Chooses the page's candidate identities before any body or submission is decoded. */
export function selectJournalDomainHistoryWindow(
  db: Database.Database,
  where: string,
  prefix: readonly [string, string],
  end: number,
  limit: number,
  sources: readonly JournalDomainHistoryHeader[] = [],
  from = -Number.MAX_SAFE_INTEGER,
  turnTarget?: JournalDomainHistoryTurnTarget
): JournalDomainHistoryHeader[] {
  const maxOwnRows = turnTarget ? Math.max(limit, turnTarget.maxOwnRows) : limit
  const inRangeSources = sources.filter(
    (source) => source.sequence >= from && source.sequence < end
  )
  const headers = [
    ...selectJournalDomainHistoryHeaders({
      db,
      where,
      prefix,
      from,
      end,
      limit,
      maxOwnRows,
      hydrateTarget: inRangeSources.length === 0 ? turnTarget : undefined
    }),
    ...inRangeSources
  ].sort(
    (a, b) => b.sequence - a.sequence || b.sequenceIndex - a.sequenceIndex || b.ordinal - a.ordinal
  )
  const boundary = headers[2 * maxOwnRows - 1]?.sequence
  return historyWindow(
    boundary === undefined ? headers : headers.filter((header) => header.sequence >= boundary),
    limit,
    turnTarget
  )
}

function windowTargetReached(
  own: number,
  turnMarkers: number,
  limit: number,
  turnTarget?: JournalDomainHistoryTurnTarget
): boolean {
  return turnTarget
    ? (own >= limit && turnMarkers >= turnTarget.minTurnMarkers) || own >= turnTarget.maxOwnRows
    : own >= limit
}

/** Reads whole sequence groups until the target is met, then on to the turns those rows belong to. */
function readRowsToTurnTarget(
  newestFirst: Iterable<SqliteRow>,
  limit: number,
  maxOwnRows: number,
  turnTarget: JournalDomainHistoryTurnTarget
): SqliteRow[] {
  const rows: SqliteRow[] = []
  let groupSeq: number | undefined
  let [groupOwn, groupTurns, own, turns] = [0, 0, 0, 0]
  let hasSubagentGroup = false
  const seenItemIds = new Set<string>()
  let groupTurnIds: string[] = []
  let missingTurnIds: Set<string> | undefined
  // Like main's 2×limit candidates: a window holding a subagent group reads on to twice its rows.
  let stopAt: number | undefined
  for (const row of newestFirst) {
    const sequence = Number(row.sequence)
    if (groupSeq !== undefined && sequence !== groupSeq) {
      own += groupOwn
      turns += groupTurns
      if (
        stopAt === undefined &&
        groupOwn > 0 &&
        windowTargetReached(own, turns, limit, turnTarget)
      ) {
        stopAt = (hasSubagentGroup ? 2 : 1) * rows.length
        if (own < maxOwnRows) {
          const missing = groupTurnIds.filter((id) => !seenItemIds.has(id))
          missingTurnIds = missing.length > 0 ? new Set(missing) : undefined
        }
      }
      groupOwn = 0
      groupTurns = 0
      groupTurnIds = []
      if (stopAt !== undefined) {
        if (missingTurnIds && (missingTurnIds.size === 0 || own >= maxOwnRows)) {
          if (missingTurnIds.size === 0 && hasSubagentGroup) {
            stopAt = Math.max(stopAt, 2 * rows.length)
          }
          missingTurnIds = undefined
        }
        if (!missingTurnIds && rows.length >= stopAt) {
          break
        }
      }
    }
    rows.push(row)
    groupSeq = sequence
    const itemId = String(row.item_id)
    seenItemIds.add(itemId)
    missingTurnIds?.delete(itemId)
    if (row.root === 1 && row.subagent_row === 0) {
      groupOwn += 1
      groupTurns += Number(row.turn_marker === 1)
      if (stopAt === undefined && typeof row.turn_item_id === 'string') {
        groupTurnIds.push(row.turn_item_id)
      }
    }
    hasSubagentGroup ||= row.subagent_group_key !== null
  }
  return rows
}

function historyHeader(row: SqliteRow): JournalDomainHistoryHeader {
  return {
    itemId: String(row.item_id),
    sequence: Number(row.sequence),
    sequenceIndex: Number(row.sequence_index),
    ordinal: Number(row.ordinal),
    own: row.root === 1 && row.subagent_row === 0,
    turnMarker: row.turn_marker === 1,
    turnItemId: row.turn_item_id === null ? null : String(row.turn_item_id),
    subagentGroupKey: row.subagent_group_key === null ? null : String(row.subagent_group_key),
    bytes: row.bytes === null ? null : Number(row.bytes),
    itemBytes: Number(row.item_bytes),
    submissionBytes: Number(row.submission_bytes),
    possibleDshRepair: row.possible_dsh === 1,
    boundedExact: row.bounded_exact === 1
  }
}

type HistoryHeadersQuery = {
  db: Database.Database
  where: string
  prefix: readonly [string, string]
  from: number
  end: number
  limit: number
  maxOwnRows: number
  hydrateTarget?: JournalDomainHistoryTurnTarget
}

/** Newest-first keyset over every scoped row: the existing 2×limit reach also caps sparse-root chats.
 *  An epoch+sequence cursor cannot split a sequence, so the boundary sequence is completed whole. */
function selectJournalDomainHistoryHeaders({
  db,
  where,
  prefix,
  from,
  end,
  limit,
  maxOwnRows,
  hydrateTarget
}: HistoryHeadersQuery): JournalDomainHistoryHeader[] {
  const columns = `item_id, sequence, sequence_index, ordinal, root, subagent_row, subagent_group_key, turn_marker, turn_item_id,
    CASE WHEN ${JOURNAL_DOMAIN_KNOWN_WIRE_SIZE_SQL} THEN 0 ELSE ${JOURNAL_DOMAIN_HISTORY_SUBMISSION_BYTES} END AS submission_bytes,
    COALESCE(CASE WHEN ${JOURNAL_DOMAIN_KNOWN_WIRE_SIZE_SQL} THEN item.wire_bytes END, octet_length(item.payload_json)) AS item_bytes,
    ${JOURNAL_DOMAIN_HISTORY_ITEM_BYTES} AS bytes,
    ${possibleShortenedDshSql('item')} AS possible_dsh,
    CASE WHEN item.wire_version=${AGENT_SESSION_ITEM_WIRE_VERSION} AND item.item_owner_json IS NULL AND item.kind IS NOT NULL AND item.kind NOT IN ('tool-call','status') THEN 1 ELSE 0 END AS bounded_exact`
  const select = (extra: string) =>
    db.prepare(
      `SELECT ${columns} FROM journal_items item WHERE ${where} AND ${extra} ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?`
    )
  const cap = 2 * maxOwnRows
  const query = select('sequence>=? AND sequence<?')
  const rows = hydrateTarget
    ? readRowsToTurnTarget(
        query.iterate(...prefix, from, end, cap),
        limit,
        maxOwnRows,
        hydrateTarget
      )
    : query.all(...prefix, from, end, cap)
  if (rows.length === cap) {
    const boundary = rows.at(-1)!.sequence
    const first = rows.findIndex((row) => row.sequence === boundary)
    // A source lifecycle row creates at most 200 positions; ordinary domain writes create one.
    const group = select('sequence=?').all(
      ...prefix,
      boundary,
      MAX_JOURNAL_LIFECYCLE_BATCH_MUTATIONS + 1
    )
    if (group.length > MAX_JOURNAL_LIFECYCLE_BATCH_MUTATIONS) {
      throw new Error('journal history exceeds the writer sequence group bound')
    }
    rows.splice(first, rows.length - first, ...group)
  }
  return rows.map(historyHeader)
}

/** Strict lower bound on an item's wire bytes without reading its body. */
export function minJournalDomainHistoryItemBytes(
  header: JournalDomainHistoryHeader,
  bounded = false
): number {
  const raw = header.itemBytes
  if (raw === undefined) {
    return 0
  }
  if (bounded) {
    const exact =
      header.boundedExact &&
      header.bytes !== null &&
      !isStructuredAgentSessionStopNote(header.itemId)
    return exact && raw <= BOUNDED_FRAME_ROW_BYTES ? raw : 0
  }
  if (header.bytes !== null) {
    return raw
  }
  return isStructuredAgentSessionStopNote(header.itemId) || raw > HISTORY_PAGE_CONTENT_BUDGET_BYTES
    ? 0
    : Math.min(raw, AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES)
}

function extendCutToMissingTurns(
  headers: readonly JournalDomainHistoryHeader[],
  group: readonly JournalDomainHistoryHeader[],
  whole: number,
  own: number,
  maxOwnRows: number
): number {
  if (own >= maxOwnRows) {
    return whole
  }
  const missing = new Set(group.flatMap((h) => (h.own && h.turnItemId ? [h.turnItemId] : [])))
  for (const header of headers) {
    if (header.sequence < whole || missing.size === 0) {
      break
    }
    missing.delete(header.itemId)
  }
  if (missing.size === 0) {
    return whole
  }
  let extendedOwn = own
  let markerSeq = whole
  for (const older of journalDomainSequenceGroups(headers)) {
    const seq = older[0]!.sequence
    if (seq >= whole) {
      continue
    }
    extendedOwn += older.filter((header) => header.own).length
    if (extendedOwn > maxOwnRows) {
      break
    }
    for (const header of older) {
      if (missing.delete(header.itemId)) {
        markerSeq = seq
      }
    }
    if (missing.size === 0) {
      break
    }
  }
  return markerSeq
}

/** Window by own-agent rows, retaining interleaved subagent work and its whole groups within the candidates. */
function historyWindow(
  headers: readonly JournalDomainHistoryHeader[],
  limit: number,
  turnTarget?: JournalDomainHistoryTurnTarget
): JournalDomainHistoryHeader[] {
  const maxOwnRows = turnTarget ? Math.max(limit, turnTarget.maxOwnRows) : limit
  let own = 0
  let turns = 0
  let cutGroup: JournalDomainHistoryHeader[] | undefined
  for (const group of journalDomainSequenceGroups(headers)) {
    const count = group.filter((header) => header.own).length
    if (count === 0) {
      continue
    }
    const overMax = Boolean(turnTarget && cutGroup && own + count > maxOwnRows)
    if (!overMax) {
      own += count
      turns += group.filter((header) => header.own && header.turnMarker).length
      cutGroup = group
    }
    if (overMax || windowTargetReached(own, turns, limit, turnTarget)) {
      const cut = cutGroup!
      let whole = extendCutToMissingTurns(headers, cut, cut[0]!.sequence, own, maxOwnRows)
      const bounded = whole
      const firstOf = new Map<string, number>()
      for (const header of headers) {
        if (header.subagentGroupKey !== null) {
          firstOf.set(header.subagentGroupKey, header.sequence)
        }
      }
      for (const header of headers) {
        if (header.sequence < whole) {
          break
        }
        if (header.subagentGroupKey !== null) {
          whole = Math.min(whole, firstOf.get(header.subagentGroupKey)!)
        }
      }
      if (turnTarget && whole < bounded) {
        let expandedOwn = 0
        for (const header of headers) {
          if (header.sequence < whole) {
            break
          }
          if (header.own && ++expandedOwn > maxOwnRows) {
            whole = bounded
            break
          }
        }
      }
      return headers.filter((header) => header.sequence >= whole)
    }
  }
  return [...headers]
}

/** Newest whole groups whose stored sizes fit; a lone first group over `maxItemBytes` is oversized. */
export function admitJournalDomainHistoryGroups(
  window: readonly JournalDomainHistoryHeader[],
  budgetBytes: number,
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  forms: Map<string, HistoryItemForm>,
  maxItemBytes = budgetBytes
): { groups: JournalDomainHistoryHeader[][]; oversized: boolean } {
  const groups: JournalDomainHistoryHeader[][] = []
  let total = 0
  const states = readJournalDomainStopStates(
    db,
    target,
    window.filter((header) => header.bytes === null).map((header) => header.itemId)
  )
  for (const group of journalDomainSequenceGroups(window)) {
    if (groups.length > 0) {
      const minBytes = group.reduce(
        (sum, h) =>
          sum + (h.bytes ?? minJournalDomainHistoryItemBytes(h) + (h.submissionBytes ?? 0)),
        0
      )
      if (total + minBytes > budgetBytes) {
        break
      }
    }
    const current = readJournalDomainClientForms(
      db,
      target,
      group.filter((header) => header.bytes === null).map((header) => header.itemId),
      new Map(),
      states
    )
    const bytes = group.reduce(
      (sum, header) =>
        sum + (header.bytes ?? current.get(header.itemId)!.bytes + (header.submissionBytes ?? 0)),
      0
    )
    if (groups.length > 0 && total + bytes > budgetBytes) {
      break
    }
    for (const [id, form] of current) {
      forms.set(id, form)
    }
    groups.push(group)
    total += bytes
    if (bytes > maxItemBytes) {
      return { groups, oversized: true }
    }
    if (total >= budgetBytes) {
      break
    }
  }
  return { groups, oversized: false }
}

/** Newest group first; each group keeps render order. */
export function* journalDomainSequenceGroups<T extends { sequence: number }>(
  rows: readonly T[]
): Generator<T[]> {
  let group: T[] = []
  for (const row of rows) {
    if (group.length > 0 && row.sequence !== group[0]!.sequence) {
      yield group.toReversed()
      group = []
    }
    group.push(row)
  }
  if (group.length > 0) {
    yield group.toReversed()
  }
}
