import { runProcess } from '@orca/process-host'
import {
  EngineError,
  type Actor,
  type EngineContext,
  type RunFailure,
  type Ticket,
  type Triage,
  type TriageAgent,
  type TriageLead,
  type TriageVerdict
} from '../contracts'
import { stripControls } from '../tickets/access'
import { triageOptions, type TriageOptions } from './options'
import { triageRole } from './role'

export { createTriageAgent } from './agent'
export { triageOptions } from './options'

const ENGINE: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }
const TERMINAL_CHARS = 8000
const FIX_MARK = '\n\n---\nTriage fix for the next run:\n'

const clip = (value: string, max: number) => stripControls(value).trim().slice(0, max)

/** Replaces an earlier triage fix, so repeated triage never piles notes into the ticket. */
const withFix = (body: string, fix: string) => {
  const at = body.indexOf(FIX_MARK)
  return `${at === -1 ? body : body.slice(0, at)}${FIX_MARK}${clip(fix, 1000)}`
}

/** Runs the org's `leadCommand`, if any, with the message on stdin. */
export function createTriageLead(options: TriageOptions): TriageLead {
  return {
    async tell(ticket, message) {
      const [program, ...args] = options.leadCommand ?? []
      if (!program) {
        return
      }
      const result = await runProcess({
        program,
        args,
        input: message,
        env: {
          ...process.env,
          QUIBO_TICKET_ID: ticket.id,
          QUIBO_TICKET_NUMBER: String(ticket.number)
        },
        timeoutMs: 30_000,
        maxOutputBytes: 64 * 1024
      })
      if (result.code !== 0) {
        throw new Error(`leadCommand exited with ${result.code}`)
      }
    }
  }
}

/**
 * Escalation for runs the code watchdog could not resolve. At most one triage per ticket per
 * window and a spend cap across tickets; it only requeues the ticket or writes, never anything else.
 */
export function createTriage(
  context: EngineContext,
  agent: TriageAgent,
  lead: TriageLead = createTriageLead(triageOptions.parse(context.config.options.triage ?? {}))
): Triage & { idle: () => Promise<void> } {
  const options = triageOptions.parse(context.config.options.triage ?? {})
  const running = new Set<Promise<void>>()
  const abort = new AbortController()

  const record = (ticketId: string, type: string, data: Record<string, unknown>) =>
    context.db.transaction((tx) =>
      context.events.append(tx, { ticketId, author: ENGINE, type: `triage.${type}`, data })
    )

  /** False when the ticket had a triage this window; refused once the budget is spent. */
  async function claim(failure: RunFailure): Promise<'claimed' | 'deduped' | string> {
    const now = context.clock.now()
    const since = new Date(now.getTime() - options.perTicketMinutes * 60_000)
    const budgetSince = new Date(now.getTime() - options.budgetWindowHours * 3_600_000)
    return context.db.transaction(async (tx) => {
      // Why: the budget spans tickets, so counting and recording must not interleave.
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext('quibo-engine:triage'))`)
      const recent = await tx.query(
        `SELECT 1 FROM events WHERE ticket_id = $1 AND type = 'triage.started'
         AND (data->>'at')::timestamptz > $2 LIMIT 1`,
        [failure.ticketId, since]
      )
      if (recent.length > 0) {
        return 'deduped'
      }
      const [spent] = await tx.query<{ total: number }>(
        `SELECT coalesce(sum((data->>'cost')::numeric), 0)::float8 AS total FROM events
         WHERE type IN ('triage.finished', 'triage.failed') AND (data->>'at')::timestamptz > $1`,
        [budgetSince]
      )
      // A triage still at work has not reported its cost: count it at the most it may spend.
      const [open] = await tx.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM events s WHERE s.type = 'triage.started'
         AND (s.data->>'at')::timestamptz > $1 AND NOT EXISTS (
           SELECT 1 FROM events e WHERE e.ticket_id = s.ticket_id
           AND e.type IN ('triage.finished', 'triage.failed') AND e.sequence > s.sequence)`,
        [budgetSince]
      )
      const committed = spent.total + open.count * options.maxCostPerRun
      if (committed + options.maxCostPerRun > options.maxCost) {
        return `The triage budget is used up: ${spent.total} of ${options.maxCost} spent in ${options.budgetWindowHours}h`
      }
      const { session: _session, ...facts } = failure
      await context.events.append(tx, {
        ticketId: failure.ticketId,
        author: ENGINE,
        type: 'triage.started',
        data: { ...facts, at: now.toISOString() }
      })
      return 'claimed'
    })
  }

  /** Puts the ticket back in the queue only if nothing touched it since the failure. */
  async function requeue(before: Ticket, verdict: TriageVerdict): Promise<boolean> {
    const current = await context.tickets.get(ENGINE, before.id)
    if (current.version !== before.version || current.status !== 'needs-owner') {
      return false
    }
    try {
      await context.tickets.update(ENGINE, before.id, before.version, {
        status: 'open',
        reason: `Requeued by triage: ${clip(verdict.diagnosis, 200)}`,
        ...(verdict.action === 'retry' && verdict.fix
          ? { body: withFix(current.body, verdict.fix) }
          : {})
      })
      return true
    } catch (error) {
      if (error instanceof EngineError && error.code === 'stale-version') {
        return false
      }
      throw error
    }
  }

  async function tellLead(ticket: Ticket, message: string): Promise<void> {
    const line = clip(message, 500)
    await context.tickets.comment(ENGINE, ticket.id, `Triage → lead: ${line}`)
    await record(ticket.id, 'lead', { message: line, at: context.clock.now().toISOString() })
    await lead.tell(ticket, line).catch((error: unknown) => {
      console.error(`[triage] could not reach the lead for ticket ${ticket.number}`, error)
    })
  }

  async function run(failure: RunFailure, guidance: string, model?: string): Promise<void> {
    const ticket = await context.tickets.get(ENGINE, failure.ticketId)
    let cost = 0
    try {
      const [comments, history, terminal] = await Promise.all([
        context.tickets.comments(ENGINE, ticket.id),
        context.tickets.history(ENGINE, ticket.id),
        failure.session && context.runner.tail
          ? context.runner.tail(failure.session).catch(() => null)
          : null
      ])
      const { session: _session, ...facts } = failure
      const reply = await agent.triage(
        {
          failure: facts,
          ticket,
          comments: comments.slice(-20),
          history: history.slice(-30),
          terminal: terminal ? terminal.slice(-TERMINAL_CHARS) : null,
          guidance,
          model
        },
        abort.signal
      )
      cost = reply.cost
      const { verdict } = reply
      const diagnosis = clip(verdict.diagnosis, 4000)
      const wantsRun = verdict.action === 'retry' || verdict.action === 'requeue'
      const requeued = wantsRun && failure.mayRequeue && (await requeue(ticket, verdict))
      const action = requeued ? verdict.action : 'diagnose'
      const fix =
        action === 'retry' && verdict.fix
          ? `\n\nFix for the next run: ${clip(verdict.fix, 1000)}`
          : ''
      await context.tickets.comment(ENGINE, ticket.id, `Triage (${action}): ${diagnosis}${fix}`)
      await record(ticket.id, 'finished', {
        action,
        asked: verdict.action,
        diagnosis,
        cost,
        at: context.clock.now().toISOString()
      })
      if (!requeued) {
        await tellLead(
          ticket,
          verdict.leadMessage ?? `Ticket #${ticket.number} needs you: ${diagnosis}`
        )
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      await record(ticket.id, 'failed', {
        error: reason,
        cost,
        at: context.clock.now().toISOString()
      })
      if (!abort.signal.aborted) {
        await tellLead(ticket, `Ticket #${ticket.number} needs you: ${failure.reason}`)
      }
    }
  }

  /** A run triage put back failed again: it could not fix it, so the lead hears, once. */
  async function reportFailedRetry(failure: RunFailure): Promise<void> {
    const [last] = await context.db.query<{ type: string; action: string | null }>(
      `SELECT type, data->>'action' AS action FROM events
       WHERE ticket_id = $1 AND type LIKE 'triage.%' ORDER BY sequence DESC LIMIT 1`,
      [failure.ticketId]
    )
    if (last?.type === 'triage.finished' && last.action !== 'diagnose') {
      const ticket = await context.tickets.get(ENGINE, failure.ticketId)
      await tellLead(
        ticket,
        `Ticket #${ticket.number} failed again after triage's ${last.action}: ${failure.reason}`
      )
    }
  }

  async function begin(failure: RunFailure, workflowName: string | null): Promise<void> {
    const role = await triageRole(context, workflowName)
    if (!role || abort.signal.aborted) {
      return
    }
    const claimed = await claim(failure)
    if (claimed === 'deduped') {
      await reportFailedRetry(failure)
      return
    }
    if (claimed !== 'claimed') {
      await record(failure.ticketId, 'refused', {
        reason: claimed,
        at: context.clock.now().toISOString()
      })
      return
    }
    await run(failure, role.guidance, role.model)
  }

  return {
    escalate(failure, workflowName) {
      if (!options.enabled || abort.signal.aborted) {
        return
      }
      const task: Promise<void> = begin(failure, workflowName)
        .catch((error: unknown) => console.error('[triage] could not triage a run', error))
        .finally(() => running.delete(task))
      running.add(task)
    },
    async stop() {
      abort.abort()
      await Promise.all(running)
    },
    /** Waits for triage at work, without stopping it. */
    async idle() {
      while (running.size > 0) {
        await Promise.all(running)
      }
    }
  }
}
