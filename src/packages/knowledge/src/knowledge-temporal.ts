import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import {
  knowledgeDateInterval,
  knowledgeTimeBounds,
  type KnowledgeTimeField,
  type KnowledgeTimeFilter
} from '../../../shared/knowledge/knowledge-temporal'

export function knowledgeRecordDate(
  record: KnowledgeRecord,
  field: KnowledgeTimeField
): string | undefined {
  const value =
    record.metadata[field] ??
    (field === 'occurred_at' ? record.metadata.fields?.occurred_at : undefined)
  if (typeof value !== 'string') {
    return undefined
  }
  try {
    knowledgeDateInterval(value)
    return value
  } catch {
    return undefined
  }
}

export function knowledgeTemporalPredicate(input: KnowledgeTimeFilter) {
  const { start, end } = knowledgeTimeBounds(input)
  return (record: KnowledgeRecord): boolean => {
    if (start === null && end === null) {
      return true
    }
    const value = knowledgeRecordDate(record, input.timeField ?? 'occurred_at')
    if (!value) {
      return false
    }
    const interval = knowledgeDateInterval(value)
    return (start === null || interval.end >= start) && (end === null || interval.start <= end)
  }
}
