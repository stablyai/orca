import type { TicketCard } from './protocol'

export const ALL = 'all'

export const STATUSES = ['all', 'active', 'needs-human', 'canary'] as const

export type Status = (typeof STATUSES)[number]

export type Filters = {
  search: string
  workflow: string
  owner: string
  status: Status
  hideDone: boolean
}

export const NO_FILTERS: Filters = { search: '', workflow: ALL, owner: ALL, status: 'all', hideDone: false }

// A prefix keeps a workflow or worker literally named "all" distinct from the All option.
export const optionValue = (name: string): string => `=${name}`

export function options(allLabel: string, names: string[]) {
  const unique = [...new Set(names.filter(Boolean))].sort((a, b) => a.localeCompare(b))
  return [
    { value: ALL, label: allLabel },
    ...unique.slice(0, 499).map((name) => ({ value: optionValue(name), label: name.slice(0, 200) }))
  ]
}

export function createMatcher(filters: Filters, done: Set<TicketCard>) {
  const query = filters.search.trim().toLowerCase()
  return (card: TicketCard): boolean =>
    (filters.workflow === ALL || filters.workflow === optionValue(card.workflow)) &&
    (filters.owner === ALL || filters.owner === optionValue(card.worker)) &&
    (!filters.hideDone || !done.has(card)) &&
    (filters.status !== 'active' || !done.has(card)) &&
    (filters.status !== 'needs-human' || card.needsHuman) &&
    (filters.status !== 'canary' || card.canary) &&
    (!query ||
      `${card.id}\n${card.title}\n${card.workflow}\n${card.worker}`.toLowerCase().includes(query))
}
