import { z } from 'zod'
import {
  EngineError,
  type Actor,
  type EngineContext,
  type EvaluationAgent,
  type EvaluationReply,
  type EvaluationRun,
  type EvaluationService,
  type Id,
  type PullRequestLookup,
  type Role
} from '../contracts'
import { forbid, mayRecordForTickets, stripControls } from '../tickets/access'
import { HeadlessFailedError } from '../triage/headless-claude'
import { createEvaluationAgent } from './agent'
import { evaluationBrief } from './brief'
import { createEvaluationLedger } from './ledger'
import { evaluationOptions } from './options'

export { evaluationOptions } from './options'

const ENGINE: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }
const STARTERS: readonly Role[] = ['owner', 'admin', 'member']
const AUTOMATIC_MS = 60_000
const dispatcherSchema = z.object({ machineId: z.string().optional() })

type Subject = { ticketId: Id; machineId: Id; repo: string; prNumber: number }

/**
 * Paid checks of how well a done ticket's merged change follows its text. Off until a person starts
 * one, or `automatic` is on. It adds results and events; it never changes a ticket.
 */
export function createEvaluations(
  context: EngineContext,
  pullRequests: Pick<PullRequestLookup, 'mergedChange'>,
  agent: EvaluationAgent = createEvaluationAgent(context)
): EvaluationService & { watch: () => void; stop: () => Promise<void> } {
  const options = evaluationOptions.parse(context.config.options.evaluations ?? {})
  const ledger = createEvaluationLedger(context, options)
  const running = new Set<Promise<unknown>>()
  const abort = new AbortController()
  let timer: NodeJS.Timeout | undefined

  const track = <T>(work: Promise<T>): Promise<T> => {
    const task: Promise<unknown> = work.catch(() => {}).finally(() => running.delete(task))
    running.add(task)
    return work
  }

  /** The machine it runs on, and bills. Read late: the service only knows it after creating the engine. */
  const ownMachine = (): Id | undefined =>
    dispatcherSchema.safeParse(context.config.options.dispatcher).data?.machineId

  async function subjectOf(ticketId: Id): Promise<Subject> {
    const [ticket] = await context.db.query<{
      status: string
      repo: string | null
      pr_number: number | null
      pr_state: string | null
    }>(
      `SELECT t.status, p.repo, f.pr_number, f.pr_state
       FROM tickets t JOIN projects p ON p.id = t.project_id
       LEFT JOIN ticket_facts f ON f.ticket_id = t.id WHERE t.id = $1`,
      [ticketId]
    )
    if (!ticket) {
      throw new EngineError('not-found', 'No such ticket')
    }
    if (ticket.status !== 'done') {
      throw new EngineError('invalid', 'Only a done ticket can be evaluated')
    }
    if (!ticket.repo || !ticket.pr_number || ticket.pr_state !== 'merged') {
      throw new EngineError(
        'invalid',
        'This ticket has no merged pull request, so it cannot be evaluated'
      )
    }
    const machineId = ownMachine()
    if (!machineId) {
      throw new EngineError('invalid', 'This engine has no machine to bill an evaluation to')
    }
    if (!(await mayRecordForTickets(context.db, machineId))) {
      throw new EngineError('invalid', "This engine's owner may not record evaluations")
    }
    return { ticketId, machineId, repo: ticket.repo, prNumber: ticket.pr_number }
  }

  async function store(
    { ticketId, machineId, prNumber }: Subject,
    uid: string,
    { answer, cost, model }: EvaluationReply,
    about: { commitSha: string; partial: boolean }
  ): Promise<void> {
    const at = context.clock.now().toISOString()
    await context.db.transaction(async (tx) => {
      // Locked first, in the order sync locks them.
      await tx.query('SELECT 1 FROM tickets WHERE id = $1 FOR KEY SHARE', [ticketId])
      await tx.query(
        `INSERT INTO ticket_evaluations (uid, ticket_id, machine_id, pr_number, commit_sha, model,
           cost_usd, requirements, summary, partial, evaluated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          uid,
          ticketId,
          machineId,
          prNumber,
          about.commitSha,
          model && stripControls(model).slice(0, 200),
          cost,
          JSON.stringify(answer.requirements),
          answer.summary,
          about.partial,
          at
        ]
      )
      // The event is also what makes other computers fetch the row.
      await context.events.append(tx, {
        ticketId,
        author: ENGINE,
        type: 'evaluation.finished',
        data: { uid, cost, commitSha: about.commitSha, at }
      })
    })
  }

  async function run(subject: Subject, uid: string): Promise<void> {
    const { ticketId, machineId, repo, prNumber } = subject
    // Null while the agent may have spent money it has not reported.
    let cost: number | null = 0
    let billed = false
    const bill = async (): Promise<void> => {
      await ledger.bill(ENGINE, ticketId, machineId, uid, cost ?? 0)
      billed = true
    }
    try {
      const change = await pullRequests.mergedChange?.(repo, prNumber)
      if (!change) {
        throw new Error(`Could not read pull request #${prNumber} from GitHub`)
      }
      if (change === 'not-merged') {
        throw new Error(`GitHub says pull request #${prNumber} is not merged`)
      }
      const [ticket, comments] = await Promise.all([
        context.tickets.get(ENGINE, ticketId),
        context.tickets.comments(ENGINE, ticketId)
      ])
      const brief = evaluationBrief(ticket, comments, prNumber, change, options.maxDiffChars)
      abort.signal.throwIfAborted()
      cost = null
      const reply = await agent.evaluate(brief, abort.signal)
      cost = reply.cost
      // Before storing: the money is spent whatever happens next.
      await bill()
      await store(subject, uid, reply, { commitSha: change.commitSha, partial: brief.partial })
    } catch (error) {
      if (error instanceof HeadlessFailedError) {
        cost = error.cost
      } else if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        cost = 0
      }
      if (!billed) {
        await bill().catch((billError: unknown) =>
          console.error(`[evaluations] could not record spend for ticket ${ticketId}`, billError)
        )
      }
      const said = error instanceof Error ? error.message : String(error)
      const reason = abort.signal.aborted
        ? 'The engine stopped before this evaluation finished.'
        : stripControls(said).slice(0, 500)
      await context.db.transaction((tx) =>
        context.events.append(tx, {
          ticketId,
          author: ENGINE,
          type: 'evaluation.failed',
          data: { uid, error: reason, cost, at: context.clock.now().toISOString() }
        })
      )
    }
  }

  async function begin(author: Actor, ticketId: Id): Promise<EvaluationRun> {
    const subject = await subjectOf(ticketId)
    if (abort.signal.aborted) {
      throw new EngineError('offline', 'The engine is stopping')
    }
    const claimed = await ledger.claim(author, ticketId, subject.machineId)
    if (claimed.uid) {
      void track(run(subject, claimed.uid)).catch((error: unknown) =>
        console.error(`[evaluations] could not finish the one of ticket ${ticketId}`, error)
      )
    }
    return claimed.run
  }

  /** Each once, on the machine that worked on it last, so linked engines do not both pay for it. */
  async function evaluateNewlyDone(since: Date): Promise<void> {
    const machineId = ownMachine()
    if (!machineId || !(await mayRecordForTickets(context.db, machineId))) {
      return
    }
    const tickets = await context.db.query<{ id: Id }>(
      `SELECT t.id FROM tickets t JOIN projects p ON p.id = t.project_id
       JOIN ticket_facts f ON f.ticket_id = t.id
       CROSS JOIN LATERAL (
         SELECT max(created_at) AS at, max(sequence) AS sequence FROM events
         WHERE ticket_id = t.id AND type = 'ticket.updated' AND data->'changes'->>'status' = 'done'
       ) done
       WHERE t.status = 'done' AND t.updated_at >= $1 AND done.at >= $1
         AND p.repo IS NOT NULL AND f.pr_state = 'merged'
         AND NOT EXISTS (SELECT 1 FROM events WHERE ticket_id = t.id
           AND type LIKE 'evaluation.%' AND sequence > done.sequence)
         AND $2 = (SELECT data->>'machineId' FROM events
           WHERE ticket_id = t.id AND type = 'claim.claimed' ORDER BY sequence DESC LIMIT 1)
       ORDER BY done.at`,
      [since, machineId]
    )
    for (const { id } of tickets) {
      if (abort.signal.aborted) {
        return
      }
      await begin(ENGINE, id).catch((error: unknown) =>
        console.error(`[evaluations] could not evaluate ticket ${id}`, error)
      )
    }
  }

  return {
    async start(actor, ticketId) {
      // It spends money, so an agent or a runner token cannot start one.
      if (actor.kind !== 'person' || !STARTERS.includes(actor.role)) {
        forbid('Only a person who may change tickets can start an evaluation')
      }
      return track(begin(actor, ticketId))
    },
    watch() {
      if (!options.automatic) {
        return
      }
      const since = context.clock.now()
      let busy = false
      timer = setInterval(() => {
        if (busy) {
          return
        }
        busy = true
        void track(evaluateNewlyDone(since))
          .catch((error: unknown) => console.error('[evaluations] automatic pass failed', error))
          .finally(() => (busy = false))
      }, AUTOMATIC_MS)
      timer.unref()
    },
    async stop() {
      clearInterval(timer)
      abort.abort()
      while (running.size > 0) {
        await Promise.all(running)
      }
    }
  }
}
