import { COLUMNS } from './columns'
import type { TicketCard } from './protocol'

export const PIPELINE_STATUSES = ['all', 'running', 'waiting', 'done'] as const

export type PipelineStatus = (typeof PIPELINE_STATUSES)[number]

export type PipelineEntry = { card: TicketCard; phase: number }

export type PipelineFilter = { status: PipelineStatus; search: string }

export const NO_PIPELINE_FILTER: PipelineFilter = { status: 'all', search: '' }

export function isDone({ card, phase }: PipelineEntry): boolean {
  return card.merged === true || phase === COLUMNS.length - 1
}

/** Waiting means a human or a pending review holds the ticket; anything else in flight is running. */
export function statusOf(entry: PipelineEntry): Exclude<PipelineStatus, 'all'> {
  if (isDone(entry)) {
    return 'done'
  }
  return entry.card.needsHuman || entry.card.review === 'pending' ? 'waiting' : 'running'
}

export function filterPipeline(entries: PipelineEntry[], filter: PipelineFilter): PipelineEntry[] {
  const query = filter.search.trim().toLowerCase()
  return entries.filter(
    (entry) =>
      (filter.status === 'all' || statusOf(entry) === filter.status) &&
      (!query ||
        [entry.card.id, entry.card.title, entry.card.pr?.label ?? '', COLUMNS[entry.phase].title]
          .join('\n')
          .toLowerCase()
          .includes(query))
  )
}
