import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type {
  Actor,
  EngineContext,
  Id,
  PullRequest,
  PullRequestLookup,
  TicketFacts,
  TicketStatus
} from '../contracts'
import { ticketBranch } from '../runner/orca/session-view'
import { mayRecordForTickets } from '../tickets/access'
import {
  FACT_COLUMNS,
  FACTS_COLUMN,
  FACTS_JOIN,
  HEAD_COLUMN,
  NO_FACTS,
  NO_HEAD,
  saveFacts,
  type PullRequestHead
} from '../tickets/ticket-facts'
import { SETTLED } from './check-pull-request'
import { currentPullRequest, replacementOf } from './current-pull-request'

/** What a lookup found, and when GitHub was asked: what happened since is not in it. */
export type Seen = { found: PullRequest[] | null; askedAt: Date }

const HOUR_MS = 3_600_000
const WEEK_MS = 7 * 24 * HOUR_MS
/** Tickets read from GitHub in one pass; the rest wait for the next. */
export const MAX_PER_PASS = 20
/** Live tickets leave room for the backlog, such as those from before facts were kept. */
const MAX_LIVE_PER_PASS = 15

/** After this many failures in a pass GitHub is not asked about that repository again. */
const MAX_FAILURES = 3

type Candidate = {
  id: Id
  number: number
  status: TicketStatus
  updated_at: Date
  repo: string
  facts: TicketFacts | null
  pull: PullRequestHead
}

/** What the ticket's history says about a new commit or review, without what reviewers wrote. */
const headline = ({ head, review }: PullRequestHead) => ({
  head,
  ...(review
    ? {
        failedChecks: review.failed.length,
        changesRequested: review.changes.length,
        openThreads: review.threads?.open ?? null,
        reviewDecision: review.decision ?? null
      }
    : {})
})

/** Keeps what GitHub says about each ticket's pull request, at the rate ENGINE-SETUP.md states. */
export function createFactsRefresh(
  context: EngineContext,
  lookup: PullRequestLookup,
  engineActor: () => Actor,
  intervalMs: number
) {
  const revertsReadAt = new Map<string, number>()
  const failedAt = new Map<Id, number>()
  const now = () => context.clock.now().getTime()

  const isLive = ({ status, facts }: Candidate): boolean =>
    !SETTLED.has(status) || facts?.prState === 'open' || facts?.prState === 'draft'

  function isDue(ticket: Candidate): boolean {
    const { facts } = ticket
    // Otherwise one that always fails would keep the others waiting.
    if (now() - (failedAt.get(ticket.id) ?? -Infinity) < 3 * intervalMs) {
      return false
    }
    if (!facts?.checkedAt) {
      return true
    }
    const age = now() - Date.parse(facts.checkedAt)
    const changedAt = facts.mergedAt ? Date.parse(facts.mergedAt) : ticket.updated_at.getTime()
    const recent = now() - changedAt < WEEK_MS
    if (isLive(ticket)) {
      // Half, so a pass that starts a moment early does not wait for the one after it.
      return age >= (recent ? intervalMs / 2 : HOUR_MS)
    }
    // Checks can finish after the merge, and a person can open the pull request after the run.
    const incomplete = facts.prNumber === null || facts.ciState === 'pending'
    // Stored before the decision was kept; one read fills it in, however old the ticket is.
    const undecided = facts.prNumber !== null && ticket.pull.review?.decision === undefined
    return ((incomplete && recent) || undecided) && age >= HOUR_MS
  }

  const machineId = () =>
    z.object({ machineId: z.string() }).safeParse(context.config.options.dispatcher).data
      ?.machineId ?? null

  async function save(
    ticket: Candidate,
    next: TicketFacts,
    pull: PullRequestHead = ticket.pull
  ): Promise<void> {
    const before = ticket.facts ?? NO_FACTS
    const changed: [string, unknown][] = FACT_COLUMNS.filter(
      ([field]) => field !== 'checkedAt' && next[field] !== before[field]
    ).map(([field]) => [field, next[field]])
    if (!isDeepStrictEqual(pull, ticket.pull)) {
      changed.push(...Object.entries(headline(pull)))
    }
    await context.db.transaction(async (tx) => {
      await saveFacts(tx, ticket.id, next, pull)
      // The event is what makes other computers fetch the row.
      if (changed.length > 0) {
        await context.events.append(tx, {
          ticketId: ticket.id,
          author: engineActor(),
          type: 'pull-request.facts',
          data: Object.fromEntries(changed)
        })
      }
    })
    ticket.facts = next
    ticket.pull = pull
  }

  /** False when GitHub did not answer; what is stored then stays. */
  async function read(ticket: Candidate, seen: Seen | undefined): Promise<boolean> {
    const checkedAt = (seen?.askedAt ?? context.clock.now()).toISOString()
    const before = ticket.facts ?? NO_FACTS
    const branch = ticketBranch(ticket)
    let number = before.prNumber
    // A finished ticket gets no other pull request, so the known one is read directly.
    if (!SETTLED.has(ticket.status) || number === null) {
      const found = seen ? seen.found : await lookup.find(ticket.repo, branch)
      if (!found) {
        return false
      }
      const current = currentPullRequest(found)
      number =
        current?.state === 'closed'
          ? (replacementOf(current, found, number) ?? current.number)
          : (current?.number ?? number)
    }
    const { sourceUrl } = before
    if (number === null) {
      await save(ticket, { ...NO_FACTS, sourceUrl, branch, checkedAt }, NO_HEAD)
      return true
    }
    const same = number === before.prNumber
    const answer = await lookup.facts?.(ticket.repo, number, same ? before.ciFirstPassed : null)
    if (!answer) {
      return false
    }
    const { head = null, review = null, ...facts } = answer
    const headSeenAt = same && head === ticket.pull.head ? ticket.pull.headSeenAt : checkedAt
    const mergedAt = facts.mergedAt && new Date(facts.mergedAt).toISOString()
    const revertedBy = same ? before.revertedBy : null
    const { previewUrl = same ? before.previewUrl : null } = facts
    await save(
      ticket,
      { ...facts, previewUrl, mergedAt, sourceUrl, revertedBy, checkedAt },
      { head, headSeenAt: head && headSeenAt, review }
    )
    return true
  }

  async function recordReverts(tickets: Candidate[], failures: Map<string, number>): Promise<void> {
    const merged = tickets.filter(({ facts }) => facts?.prState === 'merged')
    for (const repo of new Set(merged.map((ticket) => ticket.repo))) {
      if (failures.has(repo) || now() - (revertsReadAt.get(repo) ?? -Infinity) < HOUR_MS) {
        continue
      }
      revertsReadAt.set(repo, now())
      const reverts = await lookup.reverts?.(repo)
      for (const ticket of merged) {
        const by = ticket.repo === repo && reverts?.get(ticket.facts?.prNumber ?? 0)
        if (by && ticket.facts && ticket.facts.revertedBy !== by) {
          await save(ticket, { ...ticket.facts, revertedBy: by })
        }
      }
    }
  }

  /** `seen` holds what this pass already asked GitHub, by ticket. */
  return async function refresh(seen: Map<Id, Seen>): Promise<void> {
    if (!lookup.facts) {
      return
    }
    // Central takes what a cloud runner records only about the tickets it holds.
    const forAll = await mayRecordForTickets(context.db, machineId())
    // A ticket that never ran has no branch of its own.
    const tickets = await context.db.query<Candidate>(
      `SELECT tickets.id, tickets.number, tickets.status, tickets.updated_at, p.repo,
         ${FACTS_COLUMN}, ${HEAD_COLUMN}
       FROM tickets JOIN projects p ON p.id = tickets.project_id ${FACTS_JOIN}
       WHERE p.repo IS NOT NULL AND tickets.claim_number > 0
         AND ($1 OR EXISTS (SELECT 1 FROM claims c WHERE c.ticket_id = tickets.id
           AND c.machine_id = $2 AND c.expires_at > $3))
       ORDER BY f.checked_at NULLS FIRST, tickets.number DESC`,
      [forAll, machineId(), context.clock.now()]
    )
    const due = tickets.filter(isDue)
    const live = due.filter(isLive).slice(0, MAX_LIVE_PER_PASS)
    const queue = [...live, ...due.filter((ticket) => !isLive(ticket))].slice(0, MAX_PER_PASS)
    const failures = new Map<string, number>()
    for (const ticket of queue) {
      const failed = failures.get(ticket.repo) ?? 0
      if (failed >= MAX_FAILURES) {
        continue
      }
      try {
        if (await read(ticket, seen.get(ticket.id))) {
          failedAt.delete(ticket.id)
        } else {
          failedAt.set(ticket.id, now())
          failures.set(ticket.repo, failed + 1)
        }
      } catch (error) {
        console.error(`Reconciler could not record the facts of ticket ${ticket.id}`, error)
      }
    }
    if (forAll) {
      await recordReverts(tickets, failures)
    }
  }
}
