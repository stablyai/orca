import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type {
  QuiboEngineTicket,
  QuiboOrgSnapshot
} from '../../../../shared/quibo/control-room-types'
import type { QuiboExternalPullRequest } from '../../../../shared/quibo/external-ticket-schema'
import type { QuiboStandingRole } from '../../../../shared/quibo/standing-roles'
import { claimWaits } from '../../../../shared/quibo/waiting-agents'
import { matchCards } from './quibo-card-tickets'
import { externalWork, type QuiboExternalWork } from './quibo-external-ticket'
import { waitReason, waitsForLaunch } from './quibo-held-ticket'
import { COLUMNS, pipelineEntry } from './quibo-pipeline-plugin'
import { engineTaskId } from './quibo-task-items'
import { holderOf, type TicketHolder } from './quibo-ticket-visibility'

/** Null is unknown. */
export type QuiboTaskStage =
  | { kind: 'phase'; id: string }
  | { kind: 'held' }
  | { kind: 'cancelled' }
  | null

export type QuiboTaskAgents =
  | { kind: 'running' | 'waiting'; role: string | null; machine: string }
  | { kind: 'ran'; machine: string }
  | { kind: 'none' }
  | null

export type QuiboTaskFacts = {
  stage: QuiboTaskStage
  agents: QuiboTaskAgents
  /** Why a launched ticket has not started. */
  waitReason: string | null
  /** Who works on it instead of Quibo, and how far they are. */
  external: QuiboExternalWork | null
  /** Null when the engine names one this app does not know. */
  holder: TicketHolder | null
  externalPullRequests: readonly QuiboExternalPullRequest[]
  internal: boolean
  assignedTo: QuiboStandingRole | null
}

export type QuiboTaskFactsLookup = {
  byTaskId: ReadonlyMap<string, QuiboTaskFacts>
  /** The engine's tickets were read, so a card that is not listed really has none. */
  complete: boolean
}

function stageOf(ticket: QuiboEngineTicket): QuiboTaskStage {
  if (ticket.status === 'cancelled') {
    return { kind: 'cancelled' }
  }
  if (waitsForLaunch(ticket)) {
    return { kind: 'held' }
  }
  const entry = pipelineEntry(ticket, null)
  return entry && { kind: 'phase', id: COLUMNS[entry.phase].id }
}

function agentsOf(
  { id, status, lastRun }: QuiboEngineTicket,
  { claims, machines, unread }: QuiboOrgSnapshot
): QuiboTaskAgents {
  const claim = claims.find(({ ticketId }) => ticketId === id)
  if (claim) {
    const kind = claimWaits(status) ? 'waiting' : 'running'
    return { kind, role: claim.role, machine: claim.machineName }
  }
  if (lastRun === undefined || unread?.includes('claims')) {
    return null
  }
  if (lastRun === null) {
    return { kind: 'none' }
  }
  const machine = machines.find((entry) => entry.id === lastRun.machineId)
  return machine ? { kind: 'ran', machine: machine.name } : null
}

/** What the engine says of each task, by the id of its row; a Notion card stands for its ticket. */
export function collectTaskFacts(
  snapshot: QuiboOrgSnapshot | null,
  cards: readonly NotionTask[]
): QuiboTaskFactsLookup {
  const byTaskId = new Map<string, QuiboTaskFacts>()
  const factsOf = new Map<QuiboEngineTicket, QuiboTaskFacts>()
  for (const ticket of snapshot?.tickets ?? []) {
    const facts = snapshot && {
      stage: stageOf(ticket),
      agents: agentsOf(ticket, snapshot),
      waitReason: waitReason(ticket),
      external: externalWork(ticket),
      holder: holderOf(ticket),
      externalPullRequests: externalWork(ticket) ? (ticket.external?.pullRequests ?? []) : [],
      internal: ticket.internal === true,
      assignedTo: ticket.assignedTo ?? null
    }
    if (facts) {
      factsOf.set(ticket, facts)
      byTaskId.set(engineTaskId(ticket.id), facts)
    }
  }
  for (const [cardId, [ticket, ...others]] of matchCards(cards, snapshot?.tickets ?? [])) {
    const facts = factsOf.get(ticket)
    if (facts) {
      // Two tickets a card can mean: nobody can tell which one it is.
      const known = others.length === 0 ? facts : { ...facts, stage: null, agents: null }
      byTaskId.set(cardId, known)
    }
  }
  return {
    byTaskId,
    complete: snapshot?.online === true && !snapshot.unread?.includes('tickets')
  }
}
