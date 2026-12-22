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
import {
  FACT_COLUMNS,
  FACTS_COLUMN,
  FACTS_JOIN,
  NO_FACTS,
  saveFacts
} from '../tickets/ticket-facts'
import { SETTLED } from './check-pull-request'
import { currentPullRequest, replacementOf } from './current-pull-request'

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
}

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
    return incomplete && recent && age >= HOUR_MS
  }

  /** Central refuses what these roles record about a ticket they do not hold. */
  async function mayRecord(): Promise<boolean> {
    const { data } = z
      .object({ machineId: z.string() })
      .safeParse(context.config.options.dispatcher)
    const rows = await context.db.query(
      `SELECT 1 FROM machines JOIN members ON members.id = machines.owner_id
       WHERE machines.id = $1 AND members.role IN ('viewer', 'cloud-runner')`,
      [data?.machineId ?? null]
    )
    return rows.length === 0
  }

  async function save(ticket: Candidate, next: TicketFacts): Promise<void> {
    const before = ticket.facts ?? NO_FACTS
    const changed = FACT_COLUMNS.filter(
      ([field]) => field !== 'checkedAt' && next[field] !== before[field]
    ).map(([field]) => [field, next[field]])
    await context.db.transaction(async (tx) => {
      await saveFacts(tx, ticket.id, next)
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
  }

  /** False when GitHub did not answer; what is stored then stays. */
  async function read(ticket: Candidate, seen: PullRequest[] | null | undefined): Promise<boolean> {
    const before = ticket.facts ?? NO_FACTS
    const branch = ticketBranch(ticket)
    let number = before.prNumber
    // A finished ticket gets no other pull request, so the known one is read directly.
    if (!SETTLED.has(ticket.status) || number === null) {
      const found = seen === undefined ? await lookup.find(ticket.repo, branch) : seen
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
    const checkedAt = new Date(now()).toISOString()
    if (number === null) {
      await save(ticket, { ...NO_FACTS, sourceUrl, branch, checkedAt })
      return true
    }
    const same = number === before.prNumber
    const facts = await lookup.facts?.(ticket.repo, number, same ? before.ciFirstPassed : null)
    if (!facts) {
      return false
    }
    const mergedAt = facts.mergedAt && new Date(facts.mergedAt).toISOString()
    const revertedBy = same ? before.revertedBy : null
    await save(ticket, { ...facts, mergedAt, sourceUrl, revertedBy, checkedAt })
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
  return async function refresh(seen: Map<Id, PullRequest[] | null>): Promise<void> {
    if (!lookup.facts || !(await mayRecord())) {
      return
    }
    // A ticket that never ran has no branch of its own.
    const tickets = await context.db.query<Candidate>(
      `SELECT tickets.id, tickets.number, tickets.status, tickets.updated_at, p.repo,
         ${FACTS_COLUMN}
       FROM tickets JOIN projects p ON p.id = tickets.project_id ${FACTS_JOIN}
       WHERE p.repo IS NOT NULL AND tickets.claim_number > 0
       ORDER BY f.checked_at NULLS FIRST, tickets.number DESC`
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
    await recordReverts(tickets, failures)
  }
}
