import { engineTicketSlug } from '../../../../packages/quibo/src/workers/worker-list'
import type { QuiboOrgSnapshot, QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { claimWaits } from '../../../../shared/quibo/waiting-agents'
import type { QuiboComputerOption, QuiboMachineOverview } from './quibo-shell-types'
import {
  engineItemIdentity,
  type QuiboSourcedTicket,
  type QuiboWorkItems,
  type QuiboWorkItemSource
} from './quibo-work-items'

export type QuiboAttentionGroup = 'approvals' | 'waiting' | 'failed-ci'

export type QuiboAttentionItem = {
  group: QuiboAttentionGroup
  /** For approvals, the row in the Needs you view that acts on it. */
  key: string
  cardId: string
  title: string
  detail: string | null
  prNumber: number | null
  /** The slug its workspace carries; null when the ticket is not listed. */
  ticketSlug: string | null
  source: QuiboWorkItemSource | null
}

export type QuiboAttention = {
  items: readonly QuiboAttentionItem[]
  /** Computers whose approvals, agents or tickets could not be read. */
  unread: readonly string[]
  /** Computers whose version does not say what it failed to read. */
  older: readonly string[]
  loading: boolean
}

type AttentionInput = {
  activeComputer: QuiboComputerOption
  activeOrg: QuiboOrgSummary | null
  orgsLoading: boolean
  orgsFailed: boolean
  snapshot: QuiboOrgSnapshot | null
  fleet: readonly QuiboMachineOverview[]
  workItems: QuiboWorkItems
}

type Reading = {
  computer: QuiboComputerOption
  name: string
  snapshot: QuiboOrgSnapshot | null
  state: 'ready' | 'loading' | 'unread' | 'none'
}

const FINISHED = new Set(['done', 'cancelled', 'merged', 'closed'])

function readFleetEntry(entry: QuiboMachineOverview): Reading {
  const { computer, snapshot, orgs, orgsAnswered, healthChecking } = entry
  const base = { computer, snapshot, name: entry.health?.hostname || computer.label }
  if (computer.connection === 'connecting') {
    return { ...base, state: 'loading' }
  }
  if (computer.connection !== 'connected') {
    return { ...base, state: 'unread' }
  }
  if (orgsAnswered === false) {
    return { ...base, state: healthChecking ? 'loading' : 'unread' }
  }
  if (snapshot) {
    return { ...base, state: snapshot.online && !snapshot.error ? 'ready' : 'unread' }
  }
  return { ...base, state: orgs.length > 0 ? 'loading' : 'none' }
}

function readSelected(input: AttentionInput): Reading {
  const { activeComputer: computer, activeOrg, orgsFailed, orgsLoading } = input
  // Why: after a switch the previous organisation's snapshot stays until the new one arrives.
  const snapshot = input.snapshot?.org.name === activeOrg?.name ? input.snapshot : null
  const base = { computer, snapshot, name: computer.label }
  if (computer.connection === 'connecting') {
    return { ...base, state: 'loading' }
  }
  if (orgsFailed || computer.connection !== 'connected') {
    return { ...base, state: 'unread' }
  }
  if (!activeOrg) {
    return { ...base, state: orgsLoading ? 'loading' : 'none' }
  }
  if (snapshot) {
    return { ...base, state: snapshot.online && !snapshot.error ? 'ready' : 'unread' }
  }
  return { ...base, state: activeOrg.online ? 'loading' : 'unread' }
}

const missesList = ({ state, snapshot }: Reading): boolean =>
  state === 'unread' ||
  (state === 'ready' &&
    ['approvals', 'claims'].some((list) => snapshot?.unread?.includes(list) === true))

const ticketItem = (
  group: QuiboAttentionGroup,
  ticket: QuiboSourcedTicket,
  detail: string | null
): QuiboAttentionItem => ({
  group,
  key: ticket.key,
  cardId: ticket.cardId,
  title: ticket.title,
  detail,
  prNumber: ticket.facts?.prNumber ?? null,
  ticketSlug: engineTicketSlug(ticket),
  source: ticket.source
})

/** What the bell lists: each ticket once, in the first group that applies. */
export function collectQuiboAttention(input: AttentionInput): QuiboAttention {
  const { activeComputer, activeOrg, fleet, workItems } = input
  const readings = activeComputer.isAllMachines ? fleet.map(readFleetEntry) : [readSelected(input)]
  const listed = new Set<string>()
  const items: QuiboAttentionItem[] = []
  const add = (identity: string, item: QuiboAttentionItem): void => {
    if (!listed.has(identity)) {
      listed.add(identity)
      items.push(item)
    }
  }

  for (const approval of workItems.approvals) {
    add(engineItemIdentity(approval, approval.ticketId), {
      group: 'approvals',
      key: approval.key,
      cardId: approval.cardId,
      title: approval.ticketTitle,
      detail: approval.summary,
      prNumber: null,
      ticketSlug: approval.ticket && engineTicketSlug(approval.ticket),
      source: approval.source
    })
  }
  for (const ticket of workItems.gateTickets) {
    add(engineItemIdentity(ticket, ticket.id), ticketItem('approvals', ticket, ticket.reason))
  }

  // Why: a computer without this organisation reports another one, whose tickets Pipeline does not show.
  const tickets = workItems.tickets.filter(
    ({ heldBy, source }) => !heldBy && source?.orgName === activeOrg?.name
  )
  const claimed = new Set(
    readings.flatMap(({ computer, snapshot }) =>
      (snapshot?.claims ?? []).map(({ ticketId }) =>
        engineItemIdentity({ key: `${computer.id}:${ticketId}`, id: ticketId }, ticketId)
      )
    )
  )
  for (const ticket of tickets) {
    const identity = engineItemIdentity(ticket, ticket.id)
    if (claimWaits(ticket.status) && claimed.has(identity)) {
      add(identity, ticketItem('waiting', ticket, ticket.reason))
    }
  }
  for (const ticket of tickets) {
    const { facts, status } = ticket
    const prEnded = facts?.prState === 'merged' || facts?.prState === 'closed'
    if (facts?.ciState === 'failing' && !prEnded && !FINISHED.has(status)) {
      add(engineItemIdentity(ticket, ticket.id), ticketItem('failed-ci', ticket, null))
    }
  }

  return {
    items,
    unread: readings.filter(missesList).map(({ name }) => name),
    older: readings
      .filter(({ state, snapshot }) => state === 'ready' && snapshot?.unread === undefined)
      .map(({ name }) => name),
    loading: readings.some(({ state }) => state === 'loading')
  }
}
