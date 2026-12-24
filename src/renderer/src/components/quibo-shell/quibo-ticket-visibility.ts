import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'
import type { NormalizedStatusCategory } from '../task-page/split-list/types'

export const TICKET_STATES = ['open', 'in-progress', 'finished'] as const
export type TicketState = (typeof TICKET_STATES)[number]
/** Who has a synced ticket; `quibo` is also every ticket that was never synced. */
export const TICKET_HOLDERS = ['quibo', 'herdr', 'outside', 'finished'] as const
export type TicketHolder = (typeof TICKET_HOLDERS)[number]

/** Null is unknown, which no choice hides. */
export type TicketKind = { state: TicketState; holder: TicketHolder | null }

/** What is hidden rather than what is shown, so a new kind of ticket is never lost. */
export type HiddenTickets = {
  states: readonly TicketState[]
  holders: readonly TicketHolder[]
}
export const HIDDEN_AT_FIRST: HiddenTickets = { states: ['finished'], holders: [] }
export const NOTHING_HIDDEN: HiddenTickets = { states: [], holders: [] }

export function stateOfCategory(category: NormalizedStatusCategory): TicketState {
  switch (category) {
    case 'done':
    case 'cancelled':
      return 'finished'
    case 'in_progress':
    case 'in_review':
      return 'in-progress'
    case 'todo':
    case 'other':
      return 'open'
  }
}

export const holderOf = ({ heldBy }: Pick<QuiboEngineTicket, 'heldBy'>): TicketHolder | null =>
  heldBy ? (TICKET_HOLDERS.find((holder) => holder === heldBy) ?? null) : 'quibo'

export const isHidden = ({ state, holder }: TicketKind, hidden: HiddenTickets): boolean =>
  hidden.states.includes(state) || (holder !== null && hidden.holders.includes(holder))

export const showsFinished = ({ states }: HiddenTickets): boolean => !states.includes('finished')

/** One press must bring every finished ticket back, so it clears both ways of hiding them. */
export const withFinished = (hidden: HiddenTickets, shown: boolean): HiddenTickets => {
  const states = hidden.states.filter((state) => state !== 'finished')
  return shown
    ? { states, holders: hidden.holders.filter((holder) => holder !== 'finished') }
    : { ...hidden, states: [...states, 'finished'] }
}

export type TicketKindCounts = {
  states: Record<TicketState, number>
  holders: Record<TicketHolder, number>
}
export function countTicketKinds(kinds: readonly TicketKind[]): TicketKindCounts {
  const counts: TicketKindCounts = {
    states: { open: 0, 'in-progress': 0, finished: 0 },
    holders: { quibo: 0, herdr: 0, outside: 0, finished: 0 }
  }
  for (const { state, holder } of kinds) {
    counts.states[state] += 1
    if (holder) {
      counts.holders[holder] += 1
    }
  }
  return counts
}

const storageKey = (organisation: string): string => `quibo.hiddenTickets.${organisation}`

export function readHiddenTickets(organisation: string): HiddenTickets {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(storageKey(organisation)) ?? '')
    if (saved && typeof saved === 'object' && 'states' in saved && 'holders' in saved) {
      const { states, holders } = saved
      if (Array.isArray(states) && Array.isArray(holders)) {
        return {
          states: TICKET_STATES.filter((state) => states.includes(state)),
          holders: TICKET_HOLDERS.filter((holder) => holders.includes(holder))
        }
      }
    }
  } catch {
    /* nothing saved, or nothing readable */
  }
  return HIDDEN_AT_FIRST
}

export function saveHiddenTickets(organisation: string, hidden: HiddenTickets): void {
  try {
    window.localStorage.setItem(storageKey(organisation), JSON.stringify(hidden))
  } catch {
    /* kept until the next start */
  }
}
