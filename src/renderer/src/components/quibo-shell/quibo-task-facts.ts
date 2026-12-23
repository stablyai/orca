import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type {
  QuiboEngineTicket,
  QuiboOrgSnapshot
} from '../../../../shared/quibo/control-room-types'
import type { QuiboStandingRole } from '../../../../shared/quibo/standing-roles'
import { claimWaits } from '../../../../shared/quibo/waiting-agents'
import { waitReason, waitsForLaunch } from './quibo-held-ticket'
import { COLUMNS, pipelineEntry } from './quibo-pipeline-plugin'
import { attentionTitle } from './quibo-task-attention'
import { engineTaskId } from './quibo-task-items'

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
  const byTitle = new Map<string, QuiboTaskFacts>()
  for (const ticket of snapshot?.tickets ?? []) {
    const facts = snapshot && {
      stage: stageOf(ticket),
      agents: agentsOf(ticket, snapshot),
      waitReason: waitReason(ticket),
      internal: ticket.internal === true,
      assignedTo: ticket.assignedTo ?? null
    }
    if (!facts) {
      continue
    }
    byTaskId.set(engineTaskId(ticket.id), facts)
    if (!facts.internal) {
      const title = attentionTitle(ticket.title)
      // Two tickets with the card's title: nobody can tell which one it is.
      byTitle.set(title, byTitle.has(title) ? { ...facts, stage: null, agents: null } : facts)
    }
  }
  for (const card of cards) {
    const facts = byTitle.get(attentionTitle(card.title))
    if (facts) {
      byTaskId.set(card.id, facts)
    }
  }
  return {
    byTaskId,
    complete: snapshot?.online === true && !snapshot.unread?.includes('tickets')
  }
}
