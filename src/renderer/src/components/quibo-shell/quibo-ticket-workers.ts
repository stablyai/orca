import {
  engineTicketSlug,
  parseEngineWorkspace
} from '../../../../packages/quibo/src/workers/worker-list'
import type { QuiboCloudSession } from '../../../../shared/quibo/cloud-session'
import type {
  QuiboAgentClaim,
  QuiboEngineTicket,
  QuiboOrgSnapshot
} from '../../../../shared/quibo/control-room-types'
import { claimWaits } from '../../../../shared/quibo/waiting-agents'
import type { QuiboSessionTab } from './QuiboAgentsView'
import { isEngineCardId, isFinishedCloudSession, type QuiboAgentOwner } from './quibo-agent-owner'
import { sourceCardId } from './quibo-pipeline-rows'
import { ticketForSession } from './quibo-session-ticket'
import type { QuiboComputerOption } from './quibo-shell-types'

/** What one computer reported about the selected organisation. */
export type QuiboWorkerReading = {
  computer: QuiboComputerOption
  snapshot: QuiboOrgSnapshot | null
  /** Its engine has only this organisation, so a bare T-5 there can mean no other ticket. */
  onlyThisOrg: boolean
}

export type QuiboComputerCloudSession = {
  computer: QuiboComputerOption
  session: QuiboCloudSession
  owner: QuiboAgentOwner
}

export type QuiboTicketWorker = {
  key: string
  /** Null when the engine's computer did not say what it is. */
  place: 'local' | 'cloud' | null
  computerName: string
  waiting: boolean
  /** Nothing tells which organisation it works for. */
  ownerUnknown: boolean
  claim: QuiboAgentClaim | null
  session: QuiboSessionTab | null
  cloud: QuiboComputerCloudSession | null
}

export type QuiboTicketGroup = {
  key: string
  id: string
  /** Null for a ticket named by an agent that the engine did not list. */
  ticket: QuiboEngineTicket | null
  /** From the engine, or else from the source card. */
  title: string | null
  waiting: boolean
  /** Empty when the engine runs the ticket without saying which agent has it. */
  workers: QuiboTicketWorker[]
}

type WorkerSources = {
  readings: readonly QuiboWorkerReading[]
  sessions: readonly QuiboSessionTab[]
  cloudSessions: readonly QuiboComputerCloudSession[]
  /** Titles of the organisation's source cards, for tickets the engine does not list. */
  cardTitles: readonly string[]
}

type KnownTicket = { ticket: QuiboEngineTicket; computerId: string; onlyThisOrg: boolean }

const namesCard = (ticket: QuiboEngineTicket, id: string): boolean =>
  ticket.cardId.toUpperCase() === id || sourceCardId(ticket.title) === id

function sessionTicket(
  session: QuiboSessionTab,
  known: readonly KnownTicket[]
): QuiboEngineTicket | null {
  if (session.ticketSlug) {
    return (
      known.find(({ ticket }) => engineTicketSlug(ticket) === session.ticketSlug)?.ticket ?? null
    )
  }
  const candidates = known.filter(
    ({ ticket, computerId, onlyThisOrg }) =>
      !isEngineCardId(ticket.cardId) || (onlyThisOrg && computerId === session.computerId)
  )
  const byCard = ticketForSession(
    session,
    candidates.map(({ ticket }) => ticket)
  )
  const bySource = known.find(({ ticket }) => {
    const id = sourceCardId(ticket.title)
    return id !== null && ticketForSession(session, [{ ...ticket, cardId: id }]) !== null
  })
  return byCard ?? bySource?.ticket ?? null
}

/**
 * Every agent of the selected organisation's tickets, by ticket. Agents without one come apart, as do
 * those whose organisation is unknown. Another organisation's agents and finished sessions are left out.
 */
export function groupTicketWorkers({
  readings,
  sessions,
  cloudSessions,
  cardTitles
}: WorkerSources): {
  groups: QuiboTicketGroup[]
  withoutTicket: QuiboTicketWorker[]
} {
  const groups = new Map<string, QuiboTicketGroup>()
  const withoutTicket: QuiboTicketWorker[] = []
  const known: KnownTicket[] = []
  for (const { computer, snapshot, onlyThisOrg } of readings) {
    for (const ticket of snapshot?.tickets ?? []) {
      known.push({ ticket, computerId: computer.id, onlyThisOrg })
    }
  }
  const groupOf = (key: string, id: string, ticket: QuiboEngineTicket | null): QuiboTicketGroup => {
    const title =
      ticket?.title ?? cardTitles.find((card) => sourceCardId(card) === id.toUpperCase()) ?? null
    const group = groups.get(key) ?? { key, id, ticket, title, waiting: false, workers: [] }
    groups.set(key, group)
    return group
  }

  const claimed = new Set<string>()
  for (const { snapshot } of readings) {
    for (const claim of snapshot?.claims ?? []) {
      const key = `claim:${claim.ticketId}:${claim.machineId}`
      // Two computers can report the same engine.
      if (claimed.has(key)) {
        continue
      }
      claimed.add(key)
      const kind = snapshot?.machines.find(({ id }) => id === claim.machineId)?.kind
      const ticket = known.find((entry) => entry.ticket.id === claim.ticketId)?.ticket ?? null
      groupOf(claim.ticketId, claim.cardId, ticket).workers.push({
        key,
        place: kind ? (kind === 'cloud' ? 'cloud' : 'local') : null,
        computerName: claim.machineName,
        waiting: claimWaits(claim.status),
        ownerUnknown: false,
        claim,
        session: null,
        cloud: null
      })
    }
  }
  for (const { ticket } of known) {
    if (ticket.status === 'running' || ticket.status === 'stopping') {
      groupOf(ticket.id, ticket.cardId, ticket)
    }
  }

  for (const session of sessions) {
    if (session.owner === 'other') {
      continue
    }
    const ownerUnknown = session.owner === 'unknown'
    const ticket = ownerUnknown ? null : sessionTicket(session, known)
    const engine = session.ticketSlug ? parseEngineWorkspace(`quibo-${session.ticketSlug}`) : null
    // The claim's agent works in the workspace the engine made for it.
    const claimWorker =
      ticket && session.ticketSlug
        ? groups.get(ticket.id)?.workers.find((worker) => worker.claim && !worker.session)
        : undefined
    if (claimWorker) {
      claimWorker.session = session
      claimWorker.place = 'local'
      claimWorker.computerName = session.computerName
      claimWorker.waiting ||= session.waiting
      continue
    }
    const worker: QuiboTicketWorker = {
      key: `session:${session.id}`,
      place: 'local',
      computerName: session.computerName,
      waiting: session.waiting,
      ownerUnknown,
      claim: null,
      session,
      cloud: null
    }
    if (ticket) {
      groupOf(ticket.id, ticket.cardId, ticket).workers.push(worker)
    } else if (engine && !ownerUnknown) {
      groupOf(engine.slug, engine.ticketId, null).workers.push(worker)
    } else {
      withoutTicket.push(worker)
    }
  }

  for (const cloud of cloudSessions) {
    const { computer, session, owner } = cloud
    if (owner === 'other' || isFinishedCloudSession(session.status)) {
      continue
    }
    const worker: QuiboTicketWorker = {
      key: `cloud:${computer.id}:${session.id}`,
      place: 'cloud',
      computerName: computer.label,
      waiting: false,
      ownerUnknown: owner === 'unknown',
      claim: null,
      session: null,
      cloud
    }
    const id = session.ticket?.trim().toUpperCase()
    if (!id || worker.ownerUnknown) {
      withoutTicket.push(worker)
      continue
    }
    const ticket = isEngineCardId(id)
      ? known.find((entry) => entry.computerId === computer.id && namesCard(entry.ticket, id))
          ?.ticket
      : known.find((entry) => namesCard(entry.ticket, id))?.ticket
    const key = ticket?.id ?? (isEngineCardId(id) ? `${computer.id}:${id}` : id)
    groupOf(key, ticket?.cardId ?? id, ticket ?? null).workers.push(worker)
  }

  const all = [...groups.values()].map((group) => ({
    ...group,
    waiting: group.workers.some((worker) => worker.waiting)
  }))
  return {
    groups: [...all.filter((group) => group.waiting), ...all.filter((group) => !group.waiting)],
    withoutTicket
  }
}
