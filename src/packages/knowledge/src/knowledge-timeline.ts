import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import type SyncDatabase from '../../../main/sqlite/sync-database'
import type { KnowledgeQuery } from '../../../shared/knowledge/knowledge-query'
import {
  knowledgeCalendarDay,
  knowledgeDateInterval,
  knowledgeTimeBounds,
  shiftKnowledgeDay
} from '../../../shared/knowledge/knowledge-temporal'
import { knowledgeDigest } from './knowledge-record-codec'
import type { KnowledgeCatalog } from './knowledge-catalog'
import { effectiveKnowledgeRecord, knowledgeRecordRedirects } from './knowledge-record-redirects'
import { knowledgeRecordDate } from './knowledge-temporal'
import { knowledgeTemporalIds, reconcileKnowledgeDates } from './knowledge-temporal-index'
import { groupedKnowledgeSources, type KnowledgeTimelineRow } from './knowledge-timeline-groups'
import { knowledgeListRow } from './knowledge-query-row'

type Query = Extract<KnowledgeQuery, { operation: 'timeline' }>
function validate(input: Query) {
  knowledgeTimeBounds(input)
  if (
    input.group &&
    (!input.entity ||
      input.kind ||
      (input.timeField ?? 'occurred_at') !== 'occurred_at' ||
      input.mode === 'last_seen')
  ) {
    throw new Error(
      'Knowledge source timelines require an entity, occurrence time and no kind filter'
    )
  }
  if (input.mode === 'last_seen' && !input.entity) {
    throw new Error('Knowledge last_seen requires an entity')
  }
  if (input.mode !== 'day' && (input.date || input.week || input.timezone !== 'UTC')) {
    throw new Error('Knowledge date, week and timezone require day mode')
  }
  if (input.mode === 'day' && (!input.date || input.since || input.until)) {
    throw new Error('Knowledge day mode requires a date and no separate range')
  }
  if (
    input.mode === 'last_seen' &&
    (input.since || input.kind || (input.timeField && input.timeField !== 'occurred_at'))
  ) {
    throw new Error('Knowledge last_seen uses occurrence time and an optional until bound')
  }
}

function dayFilter(input: Query): (date: string) => boolean {
  if (input.mode !== 'day') {
    return () => true
  }
  const date = input.date!
  knowledgeCalendarDay(date, input.timezone)
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay()
  const first = input.week ? shiftKnowledgeDay(date, -((weekday + 6) % 7)) : date
  const last = input.week ? shiftKnowledgeDay(first, 6) : first
  return (value) => {
    const day = knowledgeCalendarDay(value, input.timezone)
    return day >= first && day <= last
  }
}

export function queryKnowledgeTimeline(
  input: Query,
  catalog: KnowledgeCatalog,
  db: SyncDatabase,
  partition: string,
  catalogSnapshot: string,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
) {
  validate(input)
  const onDay = dayFilter(input)
  const redirects = knowledgeRecordRedirects(catalog, guards)
  const records = catalog.current.map((record) => effectiveKnowledgeRecord(record, redirects))
  const visible = new Map(records.map((record) => [record.metadata.id, record]))
  const entity = redirects.get(input.entity ?? '')?.metadata.id ?? input.entity
  const query = {
    ...input,
    ...(entity ? { entity } : {}),
    ...(input.mode === 'last_seen'
      ? { order: 'desc' as const, until: input.until ?? new Date().toISOString() }
      : {})
  }
  const { offset: _offset, limit: _limit, snapshot: _prior, ...selection } = query
  const snapshot = knowledgeDigest(JSON.stringify([catalogSnapshot, selection]))
  if (input.snapshot && input.snapshot !== snapshot) {
    throw new Error('Knowledge timeline snapshot or selection changed; restart paging')
  }
  if (input.offset > 0 && !input.snapshot) {
    throw new Error('Knowledge timeline paging requires its observed snapshot')
  }
  reconcileKnowledgeDates(db, partition, records)
  const ids =
    entity && visible.get(entity)?.metadata.kind !== 'page'
      ? []
      : knowledgeTemporalIds(db, partition, query)
  const associated = ids.map((id) => visible.get(id)!).filter(Boolean)
  const field = input.timeField ?? 'occurred_at'
  let rows: KnowledgeTimelineRow[]
  if (input.group) {
    rows = groupedKnowledgeSources(entity!, associated, visible)
  } else {
    const candidates = associated.filter(
      (record) => !input.kind || catalog.types.get(record.path) === input.kind
    )
    const represented = new Set(
      candidates
        .filter((record) => {
          if (!record.metadata.source_event || !record.metadata.source_page) {
            return false
          }
          const source = visible.get(record.metadata.source_page),
            own = knowledgeRecordDate(record, field)
          const sourceDate = source && knowledgeRecordDate(source, field)
          return (
            own &&
            sourceDate &&
            (own.length === 10) === (sourceDate.length === 10) &&
            knowledgeDateInterval(own).start === knowledgeDateInterval(sourceDate).start
          )
        })
        .map((record) => record.metadata.source_page!)
    )
    rows = candidates
      .filter((record) => field !== 'occurred_at' || !represented.has(record.metadata.id))
      .flatMap((record) => {
        const date = knowledgeRecordDate(record, field)
        return date ? [{ record, date, summary: record.body.trim() }] : []
      })
  }
  const bounds = knowledgeTimeBounds(query)
  rows = rows
    .filter((row) => {
      const span = knowledgeDateInterval(row.date)
      return (
        (bounds.start === null || span.end >= bounds.start) &&
        (bounds.end === null || span.start <= bounds.end) &&
        onDay(row.date)
      )
    })
    .sort(
      (a, b) =>
        (knowledgeDateInterval(a.date).start - knowledgeDateInterval(b.date).start) *
          (query.order === 'asc' ? 1 : -1) ||
        a.record.metadata.id.localeCompare(b.record.metadata.id)
    )
  const render = (row: KnowledgeTimelineRow) => ({
    record: knowledgeListRow(row.record, catalog),
    date: row.date,
    dateField: field,
    precision: row.date.length === 10 ? 'day' : 'instant',
    summary: sliceAtCodeUnitLimit(row.summary, 1000),
    entities: (row.record.metadata.entities ?? []).filter((id) => visible.has(id)),
    ...(row.record.metadata.source_page && visible.has(row.record.metadata.source_page)
      ? { sourcePage: row.record.metadata.source_page }
      : {}),
    evidenceCount: row.record.metadata.evidence?.length ?? 0,
    ...(row.claims !== undefined ? { claims: row.claims } : {}),
    ...(row.noteRecord ? { noteRecord: row.noteRecord } : {})
  })
  const coverage = { complete: catalog.diagnostics.length === 0 }
  if (input.mode === 'last_seen') {
    return {
      entity,
      last: rows[0] ? render(rows[0]) : null,
      snapshot,
      coverage,
      selection: { timeField: field, onOrBefore: query.until, eligibility: input.eligibility }
    }
  }
  const items: ReturnType<typeof render>[] = []
  let result: {
    items: typeof items
    total: number
    offset: number
    nextOffset: number | null
    snapshot: string
    coverage: typeof coverage
  } = {
    items,
    total: rows.length,
    offset: input.offset,
    nextOffset: null,
    snapshot,
    coverage
  }
  for (const row of rows.slice(input.offset, input.offset + input.limit)) {
    const item = render(row),
      count = items.length + 1
    const candidate = {
      ...result,
      items: [...items, item],
      nextOffset: input.offset + count < rows.length ? input.offset + count : null
    }
    if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') > 24 * 1024) {
      if (!items.length) {
        throw new Error('Knowledge timeline row exceeds its response budget')
      }
      break
    }
    items.push(item)
    result = { ...candidate, items }
  }
  return result
}
