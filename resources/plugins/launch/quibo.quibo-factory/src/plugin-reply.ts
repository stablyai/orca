import type { Insights } from './insights-protocol'
import type { MembersView } from './members-protocol'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

// A reply off the protocol is treated as no answer, so the panel says so instead of rendering blank.
export function isMembersView(value: unknown): value is MembersView {
  return isRecord(value) && Array.isArray(value.members) && 'organisation' in value
}

export function isInsights(value: unknown): value is Insights {
  return (
    isRecord(value) &&
    typeof value.configured === 'boolean' &&
    isRecord(value.totals) &&
    Array.isArray(value.traces) &&
    Array.isArray(value.byDay) &&
    Array.isArray(value.byModel) &&
    Array.isArray(value.bySession)
  )
}
