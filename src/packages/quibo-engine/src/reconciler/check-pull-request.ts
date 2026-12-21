import type {
  Actor,
  EngineContext,
  Finding,
  PullRequest,
  PullRequestLookup,
  RunSession,
  SessionInspection,
  SessionState,
  Ticket,
  TicketEvent,
  TicketStatus
} from '../contracts'
import { ticketBranch } from '../runner/orca/session-view'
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

type PullRequestCheckDeps = {
  context: EngineContext
  pullRequests: PullRequestLookup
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
  pullRequests,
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

  return async function checkPullRequest(
    listed: Ticket,
    repo: string,
    sessions: ObservedSession[] | null
  ): Promise<Finding | null> {
    const found = await pullRequests.find(repo, ticketBranch(listed))
    const current = found && currentPullRequest(found)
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
    const busy =
      !sessions ||
      sessions.some((entry) => entry.state !== 'dead') ||
      (await context.claims.get(engineActor(), ticket.id)) !== null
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
