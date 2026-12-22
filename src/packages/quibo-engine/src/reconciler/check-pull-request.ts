import type {
  Actor,
  EngineContext,
  Finding,
  PullRequest,
  RunSession,
  SessionInspection,
  SessionState,
  Ticket,
  TicketEvent,
  TicketStatus,
  WorkflowStep
} from '../contracts'
import { keepsPosition, readPosition, type Position } from '../dispatcher/position'
import { mergeCounts, mergeStepAt, placeOf } from '../dispatcher/position-moves'
import { readGithubState } from '../tickets/ticket-facts'
import {
  TRACKED,
  currentPullRequest,
  relaunchedSince,
  replacementOf,
  trackedPullRequest
} from './current-pull-request'

export type ObservedSession = {
  session: RunSession
  state: SessionState
  inspection: SessionInspection
}

export const SETTLED: ReadonlySet<TicketStatus> = new Set(['done', 'cancelled', 'stopping'])

type Place = { position: Position; steps: WorkflowStep[]; index: number }

type PullRequestCheckDeps = {
  context: EngineContext
  engineActor: () => Actor
  report: (
    history: TicketEvent[],
    finding: Finding,
    change?: { ticket: Ticket; status: TicketStatus }
  ) => Promise<Finding | null>
  unclear: (
    history: TicketEvent[],
    ticket: Ticket,
    finding: Omit<Finding, 'ticketId' | 'action'>
  ) => Promise<Finding | null>
}

/** Compares a ticket with the pull request it is on now, ignoring those a newer one replaced. */
export function createPullRequestCheck({
  context,
  engineActor,
  report,
  unclear
}: PullRequestCheckDeps) {
  /** Kept as an event, so a later pass still knows it when GitHub's search does not. */
  async function track(ticket: Ticket, history: TicketEvent[], number: number): Promise<void> {
    if (trackedPullRequest(history) === number) {
      return
    }
    await context.db.transaction((tx) =>
      context.events.append(tx, {
        ticketId: ticket.id,
        author: engineActor(),
        type: TRACKED,
        data: { number }
      })
    )
  }

  async function noteSuperseded(ticket: Ticket, closed: PullRequest, by: number): Promise<void> {
    await context.tickets.comment(
      engineActor(),
      ticket.id,
      `Pull request #${closed.number} was closed because #${by} replaced it. Nothing else changed.`,
      `pr-superseded:${ticket.id}:${closed.number}`
    )
  }

  /** Null where the ticket's workflow keeps no position. */
  async function placeIn(ticket: Ticket): Promise<Place | null> {
    const position = ticket.workflowName && (await readPosition(context.db, ticket.id))
    if (!position || !ticket.workflowName) {
      return null
    }
    const { steps } = await context.workflows.get(engineActor(), ticket.workflowName)
    return keepsPosition(steps) ? { position, steps, index: placeOf(position, steps) } : null
  }

  /** Only a run moves a ticket to another step, so this at most lets one start. */
  async function letRunGoOn(
    history: TicketEvent[],
    ticket: Ticket,
    merged: PullRequest,
    { position, steps, index }: Place
  ): Promise<Finding | null> {
    if (ticket.status !== 'needs-owner' || index === -1 || index > mergeStepAt(steps)) {
      return null
    }
    const state = await readGithubState(context.db, ticket.id)
    const isStored = state?.prState === 'merged' && state.prNumber === merged.number
    if (!isStored || !state.mergedAt || !mergeCounts(position, state.mergedAt)) {
      return null
    }
    const finding = {
      ticketId: ticket.id,
      kind: 'pr-merged' as const,
      action: 'fixed' as const,
      key: `pr-merged:${merged.number}`,
      detail: `pull request #${merged.number} was merged`,
      sessionId: null
    }
    return report(history, finding, { ticket, status: 'open' })
  }

  return async function checkPullRequest(
    listed: Ticket,
    found: PullRequest[],
    sessions: ObservedSession[] | null
  ): Promise<Finding | null> {
    const current = currentPullRequest(found)
    if (!current) {
      return null
    }
    // Read after the lookup, ticket first: a relaunch meanwhile is in the history or makes the version stale.
    const ticket = await context.tickets.get(engineActor(), listed.id)
    if (SETTLED.has(ticket.status)) {
      return null
    }
    const history = await context.tickets.history(engineActor(), ticket.id)
    const replacement =
      current.state === 'closed'
        ? replacementOf(current, found, trackedPullRequest(history))
        : current.number
    await track(ticket, history, replacement ?? current.number)
    if (replacement !== null) {
      const superseded = found.filter(
        (entry) => entry.state === 'closed' && (entry === current || entry.number < replacement)
      )
      for (const entry of superseded) {
        await noteSuperseded(ticket, entry, replacement)
      }
    }
    if (current.state === 'open') {
      return null
    }
    if (current.state === 'closed') {
      if (replacement !== null || relaunchedSince(current, history)) {
        return null
      }
      return unclear(history, ticket, {
        kind: 'pr-closed',
        key: `pr-closed:${current.number}`,
        detail: `pull request #${current.number} was closed without merging`,
        sessionId: null
      })
    }
    const merged = current
    const place = await placeIn(ticket)
    if (place && merged.closedAt && !mergeCounts(place.position, merged.closedAt)) {
      return null
    }
    const claimed = (await context.claims.get(engineActor(), ticket.id)) !== null
    const { kind } = place?.steps[place.index] ?? {}
    // No agent works at these steps; the run that waits there sees the merge itself.
    const waits = kind === 'person' || kind === 'check'
    const busy =
      !waits && (!sessions || sessions.some((entry) => entry.state !== 'dead') || claimed)
    if (busy) {
      if (relaunchedSince(merged, history)) {
        return null
      }
      return unclear(history, ticket, {
        kind: 'pr-merged',
        key: `pr-merged-busy:${merged.number}`,
        detail: `pull request #${merged.number} is merged but an agent may still be on the ticket`,
        sessionId: null
      })
    }
    if (place) {
      return claimed ? null : letRunGoOn(history, ticket, merged, place)
    }
    return report(
      history,
      {
        ticketId: ticket.id,
        kind: 'pr-merged',
        action: 'fixed',
        key: `pr-merged:${merged.number}`,
        detail: `pull request #${merged.number} was merged`,
        sessionId: null
      },
      { ticket, status: 'done' }
    )
  }
}
