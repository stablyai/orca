import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import { knowledgeDateInterval } from '../../../shared/knowledge/knowledge-temporal'
import { knowledgeRecordDate } from './knowledge-temporal'

export type KnowledgeTimelineRow = {
  record: KnowledgeRecord
  date: string
  summary: string
  claims?: number
  noteRecord?: string
}
type Group = {
  source: KnowledgeRecord
  note?: KnowledgeRecord
  event?: KnowledgeRecord
  claims: KnowledgeRecord[]
}
const noteRank = (record: KnowledgeRecord) =>
  (record.metadata.lifecycle === 'active' &&
  (!record.metadata.expires_at || Date.parse(record.metadata.expires_at) > Date.now())
    ? 2
    : 0) + (record.body.trim() ? 1 : 0)

function differentOccurrence(record: KnowledgeRecord, date: string): boolean {
  const value = knowledgeRecordDate(record, 'occurred_at')
  if (!value) {
    return false
  }
  const own = knowledgeDateInterval(value),
    source = knowledgeDateInterval(date)
  return own.end < source.start || own.start > source.end
}

export function groupedKnowledgeSources(
  entity: string,
  associated: readonly KnowledgeRecord[],
  visible: ReadonlyMap<string, KnowledgeRecord>
): KnowledgeTimelineRow[] {
  const groups = new Map<string, Group>()
  const standalone: KnowledgeRecord[] = []
  const get = (source: KnowledgeRecord) => {
    let value = groups.get(source.metadata.id)
    if (!value) {
      value = { source, claims: [] }
      groups.set(source.metadata.id, value)
    }
    return value
  }
  for (const record of associated) {
    const m = record.metadata
    if (m.kind === 'relationship') {
      const other = m.from === entity ? m.to : m.to === entity ? m.from : undefined
      const source = other && other !== entity ? visible.get(other) : undefined
      if (source?.metadata.kind === 'page') {
        const group = get(source)
        if (!group.note || noteRank(record) > noteRank(group.note)) {
          group.note = record
        }
      }
    } else if (m.kind === 'claim' && (m.entities?.includes(entity) || m.owner === entity)) {
      const source =
        m.source_page && m.source_page !== entity ? visible.get(m.source_page) : undefined
      if (!source || source.metadata.kind !== 'page') {
        standalone.push(record)
        continue
      }
      const sourceDate = knowledgeRecordDate(source, 'occurred_at')
      if (sourceDate && differentOccurrence(record, sourceDate)) {
        standalone.push(record)
        continue
      }
      const group = get(source)
      if (m.source_event) {
        if (
          !group.event ||
          (!knowledgeRecordDate(group.event, 'occurred_at') &&
            knowledgeRecordDate(record, 'occurred_at'))
        ) {
          group.event = record
        }
      } else {
        group.claims.push(record)
      }
    }
  }
  const events = new Map<string, KnowledgeRecord>()
  for (const record of visible.values()) {
    const m = record.metadata
    if (
      m.kind === 'claim' &&
      m.source_event &&
      m.source_page &&
      !events.has(m.source_page) &&
      knowledgeRecordDate(record, 'occurred_at')
    ) {
      events.set(m.source_page, record)
    }
  }
  const rows: KnowledgeTimelineRow[] = []
  for (const group of groups.values()) {
    const event = group.event ?? events.get(group.source.metadata.id)
    const date =
      knowledgeRecordDate(group.source, 'occurred_at') ??
      (event && knowledgeRecordDate(event, 'occurred_at'))
    if (!date) {
      standalone.push(...group.claims)
      continue
    }
    const separate = group.claims.filter((claim) => differentOccurrence(claim, date))
    standalone.push(...separate)
    rows.push({
      record: group.source,
      date,
      summary: group.note?.body.trim() || event?.body.trim() || '',
      claims: group.claims.length - separate.length,
      ...(group.note ? { noteRecord: group.note.metadata.id } : {})
    })
  }
  for (const record of standalone) {
    const date = knowledgeRecordDate(record, 'occurred_at')
    if (date) {
      rows.push({ record, date, summary: record.body.trim() })
    }
  }
  return rows
}
