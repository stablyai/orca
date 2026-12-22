import type { QuiboTicketOutcome } from '../../../../shared/quibo/control-room-types'
import { usagePeriodStart } from './quibo-usage-totals'

export type QuiboEvalGrouping = 'week' | 'agent' | 'model'
/** `known` is how many tickets the average covers. */
export type QuiboEvalAverage = { known: number; average: number | null }
export type QuiboEvalGroup = {
  key: string | null
  tickets: number
  /** A share from 0 to 1. */
  ciFirstPass: QuiboEvalAverage
  reviewRounds: QuiboEvalAverage
  merged: number
  reverted: number
  cost: QuiboEvalAverage
  startToMergeMs: QuiboEvalAverage
  /** A share from 0 to 1. */
  followsTicket: QuiboEvalAverage
}

export function startToMergeMs({ startedAt, facts }: QuiboTicketOutcome): number | null {
  const ms = startedAt && facts?.mergedAt ? Date.parse(facts.mergedAt) - Date.parse(startedAt) : -1
  return ms >= 0 ? ms : null
}

/** Null when any session's cost is missing: a part of the cost would pull the average down. */
const wholeCost = (ticket: QuiboTicketOutcome): number | null =>
  ticket.unknownSessions === 0 ? ticket.costUsd : null

function averageOf(values: readonly (number | null | undefined)[]): QuiboEvalAverage {
  const known = values.filter((value) => typeof value === 'number')
  const sum = known.reduce((total, value) => total + value, 0)
  return { known: known.length, average: known.length ? sum / known.length : null }
}

export function summariseEvals(
  key: string | null,
  tickets: readonly QuiboTicketOutcome[]
): QuiboEvalGroup {
  const merged = tickets.filter(({ facts }) => facts?.prState === 'merged')
  const firstPasses = tickets.map(({ facts }) => facts?.ciFirstPassed ?? null)
  return {
    key,
    tickets: tickets.length,
    ciFirstPass: averageOf(firstPasses.map((passed) => (passed === null ? null : Number(passed)))),
    reviewRounds: averageOf(tickets.map(({ facts }) => facts?.reviewRounds)),
    merged: merged.length,
    reverted: merged.filter(({ facts }) => facts?.revertedBy).length,
    cost: averageOf(tickets.map(wholeCost)),
    startToMergeMs: averageOf(tickets.map(startToMergeMs)),
    followsTicket: averageOf(tickets.map(({ evaluation }) => evaluation?.score))
  }
}

function groupKeys(
  ticket: QuiboTicketOutcome,
  grouping: QuiboEvalGrouping
): readonly (string | null)[] {
  if (grouping === 'week') {
    return [usagePeriodStart('this-week', new Date(ticket.closedAt))?.slice(0, 10) ?? null]
  }
  const keys = grouping === 'agent' ? ticket.agents : ticket.models
  return keys.length > 0 ? keys : [null]
}

/** Newest week first, or most tickets first with the unknown last. */
export function groupEvals(
  tickets: readonly QuiboTicketOutcome[],
  grouping: QuiboEvalGrouping
): QuiboEvalGroup[] {
  const groups = new Map<string | null, QuiboTicketOutcome[]>()
  for (const ticket of tickets) {
    for (const key of groupKeys(ticket, grouping)) {
      groups.set(key, [...(groups.get(key) ?? []), ticket])
    }
  }
  return [...groups]
    .map(([key, members]) => summariseEvals(key, members))
    .sort((a, b) =>
      grouping === 'week'
        ? (b.key ?? '').localeCompare(a.key ?? '')
        : Number(a.key === null) - Number(b.key === null) || b.tickets - a.tickets
    )
}
