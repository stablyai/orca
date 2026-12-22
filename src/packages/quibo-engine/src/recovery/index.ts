import { z } from 'zod'
import {
  EngineError,
  type Actor,
  type EngineContext,
  type Id,
  type Recovery,
  type RunSession,
  type Ticket
} from '../contracts'
import { requireWrite } from '../tickets/access'
import { LEASE_EXPIRED_REASON } from '../tickets/repeated-failures'
import { recordLeftUsage } from './left-usage'
import { createLeftWaiting } from './left-waiting'

const optionsSchema = z.strictObject({
  intervalMs: z.number().int().positive().default(2000)
})

const dispatcherSchema = z.object({ machineId: z.string().optional() })

type Intent = 'Cancelled' | 'Deleted'

export function createRecovery(context: EngineContext): Recovery & { stop: () => void } {
  let timer: NodeJS.Timeout | undefined
  let queue: Promise<unknown> = Promise.resolve()

  const exclusively = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work)
    queue = result.catch(() => {})
    return result
  }

  const engineActor = (): Actor => {
    const machineId = dispatcherSchema.safeParse(context.config.options.dispatcher).data?.machineId
    return {
      kind: 'engine',
      memberId: null,
      machineId: machineId ?? null,
      role: 'owner'
    }
  }

  const pickUpLeftWaiting = createLeftWaiting(context, engineActor)

  const move = async (ticket: Ticket, status: Ticket['status'], reason: string) => {
    if (ticket.status !== status || ticket.reason !== reason) {
      await context.tickets.update(engineActor(), ticket.id, ticket.version, { status, reason })
    }
  }

  /** No claim can mean another machine already finished it: never judge a stale copy. */
  const stillIn = async (ticket: Ticket): Promise<Ticket | null> => {
    await context.refresh?.()
    const current = await context.tickets.get(engineActor(), ticket.id)
    return current?.status === ticket.status ? current : null
  }

  const sessionsOf = async (ticketId: Id) => {
    const all = await context.runner.sessions()
    return Promise.all(
      all
        .filter((session) => session.ticketId === ticketId)
        .map(async (session) => ({ session, state: await context.runner.state(session) }))
    )
  }

  /** Moves a ticket whose lease expired; `drop` also lets go of its claim. */
  const moveExpired = async (
    ticket: Ticket,
    status: Ticket['status'],
    reason: string,
    drop: boolean
  ) => {
    const expired = await context.claims.expired()
    const claim = expired.find((candidate) => candidate.ticketId === ticket.id)
    if (claim) {
      // A runner may write on a ticket only under a live claim, so hold it for the move.
      await context.claims.renew(engineActor(), claim).catch((error: unknown) => {
        if (!(error instanceof EngineError && error.code === 'claim-lost')) {
          throw error
        }
      })
    }
    await move(ticket, status, reason)
    if (claim && drop) {
      // Still a sweep, so the run it belonged to may take it back.
      await context.claims.release(engineActor(), claim, true)
    } else if (claim) {
      // Sent now: the runner is refused once the lease lapses again.
      await context.refresh?.()
    }
  }

  /** A `running` ticket nobody heartbeats: queue it again only if no agent can be left. */
  const requeue = async (stale: Ticket) => {
    // Our own run renews a lease that an outage expired, and records its result.
    if (
      context.dispatcher.isRunning(stale.id) ||
      (await context.claims.get(engineActor(), stale.id))
    ) {
      return
    }
    const ticket = await stillIn(stale)
    if (!ticket) {
      return
    }
    const sessions = await sessionsOf(ticket.id)
    if (sessions.some(({ state }) => state === 'live')) {
      await move(ticket, 'running', 'An agent from an earlier run is still running')
      await context.dispatcher.adopt(ticket)
    } else if (sessions.some(({ state }) => state === 'cannot-tell')) {
      // Never taken as dead: a person decides, so no second agent starts on the worktree.
      const reason = 'Cannot tell whether the earlier agent is still running'
      await moveExpired(ticket, 'needs-owner', reason, false)
      const session = sessions.find(({ state }) => state === 'cannot-tell')?.session ?? null
      context.triage?.escalate(
        {
          ticketId: ticket.id,
          step: null,
          kind: 'cannot-tell',
          reason,
          session,
          mayRequeue: false
        },
        ticket.workflowName
      )
    } else {
      const dead = sessions.map(({ session }) => session)
      await recordLeftUsage(context, engineActor(), ticket, dead)
      await moveExpired(ticket, 'open', LEASE_EXPIRED_REASON, true)
    }
  }

  const stopAgent = async (ticket: Ticket, session: RunSession) => {
    try {
      await context.runner.stop(session)
    } catch (error) {
      console.error(`[recovery] could not stop the agent of ticket ${ticket.number}`, error)
    }
  }

  /** Leaves `stopping` only once every agent is confirmed dead. */
  const finishStopping = async (ticket: Ticket) => {
    // Read first: a live lease may still be starting an agent that is not listed yet.
    const claim = await context.claims.get(engineActor(), ticket.id)
    for (const { session, state } of await sessionsOf(ticket.id)) {
      if (state !== 'dead') {
        await stopAgent(ticket, session)
      }
    }
    const sessions = await sessionsOf(ticket.id)
    if (claim || sessions.some(({ state }) => state !== 'dead')) {
      return
    }
    const current = await stillIn(ticket)
    if (!current) {
      return
    }
    const dead = sessions.map(({ session }) => session)
    await recordLeftUsage(context, engineActor(), current, dead)
    await moveExpired(
      current,
      'cancelled',
      current.reason?.startsWith('Deleted') ? 'Deleted' : 'Cancelled',
      true
    )
  }

  const settle = async (ticket: Ticket) => {
    try {
      if (ticket.status === 'running') {
        await requeue(ticket)
      } else if (ticket.status === 'stopping') {
        await finishStopping(ticket)
      }
    } catch (error) {
      // A write that lost a race is retried by the next sweep.
      if (!(error instanceof EngineError && error.code === 'stale-version')) {
        console.error(`[recovery] could not recover ticket ${ticket.number}`, error)
      }
    }
  }

  const sweep = () =>
    exclusively(async () => {
      for (const ticket of await context.tickets.list(engineActor())) {
        await settle(ticket)
      }
      await pickUpLeftWaiting()
    })

  const stop = () => {
    clearInterval(timer)
    timer = undefined
  }

  const markStopping = async (actor: Actor, ticketId: Id, intent: Intent) => {
    for (let attempt = 1; ; attempt++) {
      const ticket = await context.tickets.get(actor, ticketId)
      if (intent === 'Cancelled') {
        if (ticket.status === 'cancelled' || ticket.status === 'stopping') {
          return
        }
        if (ticket.status === 'done') {
          throw new EngineError('invalid', 'A done ticket cannot be cancelled')
        }
      } else if (ticket.status === 'cancelled') {
        return
      }
      try {
        await context.tickets.update(actor, ticketId, ticket.version, {
          status: 'stopping',
          reason: `${intent}: waiting for the agent to stop`
        })
        return
      } catch (error) {
        const stale = error instanceof EngineError && error.code === 'stale-version'
        if (!stale || attempt === 3) {
          throw error
        }
      }
    }
  }

  const retire = async (actor: Actor, ticketId: Id, intent: Intent) => {
    await requireWrite(context.db, actor, ticketId, context.clock.now())
    await markStopping(actor, ticketId, intent)
    if (intent === 'Deleted') {
      // Events and messages are append-only, so a deleted ticket keeps its row.
      await context.db.transaction(async (tx) => {
        // A repeated remove must not record the deletion twice; the row lock orders two at once.
        await tx.query('SELECT 1 FROM tickets WHERE id = $1 FOR UPDATE', [ticketId])
        const recorded = await tx.query(
          `SELECT 1 FROM events WHERE ticket_id = $1 AND type = 'ticket.deleted'`,
          [ticketId]
        )
        if (recorded.length === 0) {
          const event = { ticketId, author: actor, type: 'ticket.deleted', data: {} }
          await context.events.append(tx, event)
        }
      })
    }
    await exclusively(async () => settle(await context.tickets.get(engineActor(), ticketId)))
  }

  return {
    async reconcile() {
      const parsed = optionsSchema.safeParse(context.config.options.recovery ?? {})
      if (!parsed.success) {
        throw new EngineError('invalid', `recovery options: ${parsed.error.message}`)
      }
      stop()
      await sweep()
      // Leases of a killed engine expire minutes later, so one pass at start is not enough.
      timer = setInterval(() => {
        sweep().catch((error: unknown) => {
          // The engine has no hook to stop recovery, so a closed database ends the loop.
          if (error instanceof Error && error.message.includes('after calling end')) {
            stop()
          } else {
            console.error('[recovery] sweep failed', error)
          }
        })
      }, parsed.data.intervalMs)
      timer.unref()
    },

    stop,
    cancel: (actor, ticketId) => retire(actor, ticketId, 'Cancelled'),
    remove: async (actor, ticketId) => {
      if (actor.role === 'cloud-runner') {
        throw new EngineError('forbidden', 'A cloud runner cannot delete tickets')
      }
      await retire(actor, ticketId, 'Deleted')
    }
  }
}
