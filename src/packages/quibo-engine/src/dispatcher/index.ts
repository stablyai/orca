import { z } from 'zod'
import {
  EngineError,
  type Actor,
  type Claim,
  type Dispatcher,
  type EngineContext,
  type Id,
  type Machine,
  type Ticket
} from '../contracts'
import { findHost } from './host-room'
import { useMachineAllowance as consumeAllowance } from '../approvals'
import { followRun, type ClaimedTicket, type InFlight } from './follow-run'
import { SINGLE_STEP, takeBackRun } from './resume-point'
import { routeWorkflowless, routingSchema } from './routing'

const optionsSchema = z.strictObject({
  /** The machine this engine starts agents on; without it nothing runs. */
  machineId: z.string().optional(),
  secretNames: z.array(z.string()).optional(),
  intervalMs: z.number().int().positive().default(2000),
  unsentDir: z.string().optional(),
  maxConcurrent: z.number().int().positive().default(1),
  /** Below these the machine claims nothing new; 0 turns a check off. */
  minFreeDiskBytes: z
    .number()
    .nonnegative()
    .default(2 * 1024 ** 3),
  minFreeMemoryBytes: z
    .number()
    .nonnegative()
    .default(512 * 1024 ** 2),
  /** Without it, tickets keep the workflow they were given and never get routed. */
  routing: routingSchema.optional()
})

const PICKABLE: Ticket['status'][] = ['open', 'waiting', 'needs-approval']

export function createDispatcher(context: EngineContext): Dispatcher {
  const inFlight = new Map<Id, InFlight>()
  let timer: NodeJS.Timeout | undefined
  let stopping = false
  let queue: Promise<unknown> = Promise.resolve()

  const options = () => {
    const parsed = optionsSchema.safeParse(context.config.options.dispatcher ?? {})
    if (!parsed.success) {
      throw new EngineError('invalid', `dispatcher options: ${parsed.error.message}`)
    }
    return parsed.data
  }

  /** Picking and claiming happen one at a time, so a tick and a launch cannot overlap. */
  const exclusively = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work)
    queue = result.catch(() => {})
    return result
  }

  const engineActor = (host?: Machine): Actor => ({
    kind: 'engine',
    memberId: host?.ownerId ?? null,
    machineId: host?.id ?? null,
    role: 'owner'
  })

  const dispatch = async (picked: Ticket, host: Machine | undefined, machines: Machine[]) => {
    const actor = engineActor(host)
    let ticket = picked
    // A paused run keeps its status; only queued tickets get a new reason.
    const hold = async (status: 'waiting' | 'needs-owner', reason: string) => {
      const unchanged = ticket.status === status && ticket.reason === reason
      if (ticket.status === 'needs-approval' || unchanged) {
        return
      }
      try {
        // Only over the version judged: another engine may have claimed the ticket since.
        await context.tickets.update(actor, ticket.id, ticket.version, { status, reason })
      } catch (error) {
        if (!(error instanceof EngineError && error.code === 'stale-version')) {
          throw error
        }
      }
    }
    const { routing } = options()
    if (routing && !ticket.workflowName) {
      const routed = await routeWorkflowless(context, actor, ticket, routing)
      if (routed.kind === 'held') {
        await hold('needs-owner', routed.reason)
        return
      }
      ticket = routed.ticket
    }
    let steps = SINGLE_STEP
    if (ticket.workflowName) {
      try {
        steps = (await context.workflows.get(actor, ticket.workflowName)).steps
      } catch (error) {
        if (!(error instanceof EngineError && error.code === 'not-found')) {
          throw error
        }
        await hold('needs-owner', error.message)
        return
      }
    }
    const verdicts = await Promise.all(
      machines.map(async (machine) => ({
        machine,
        verdict: await context.workflows.eligibility(actor, ticket, machine)
      }))
    )
    const mine = verdicts.find(({ machine }) => machine.id === host?.id)?.verdict
    if (!host || mine?.kind !== 'eligible') {
      const elsewhere = verdicts.find(({ verdict }) => verdict.kind === 'eligible')
      const blocked = verdicts.find(({ verdict }) => verdict.kind === 'needs-owner')?.verdict
      if (!elsewhere && blocked?.kind === 'needs-owner') {
        await hold('needs-owner', blocked.reason)
      } else if (mine && mine.kind !== 'eligible') {
        await hold('waiting', mine.reason)
      } else {
        await hold('waiting', 'This engine has no machine to run agents on')
      }
      return
    }
    const budget = await context.budget.mayClaim(actor, ticket.id, host.id)
    if (!budget.allowed) {
      await hold('waiting', budget.reason)
      return
    }
    const project = (await context.members.projects(actor)).find((p) => p.id === ticket.projectId)
    if (!project) {
      await hold('needs-owner', 'The project of this ticket is missing')
      return
    }
    const claim = await context.claims.claim(actor, ticket.id, host.id)
    if (!claim) {
      return
    }
    // A central claim syncs first: the ticket may have been finished elsewhere meanwhile.
    const current = await context.tickets.get(actor, ticket.id)
    if (!PICKABLE.includes(current.status)) {
      await context.claims.release(actor, claim)
      return
    }
    await consumeAllowance(context, actor, ticket.id, host.id)
    follow({ actor, ticket: current, claim, project, steps })
  }

  const follow = (claimed: ClaimedTicket) =>
    followRun(context, inFlight, claimed, {
      pollMs: options().intervalMs,
      isStopping: () => stopping
    })

  /** Why launching this ticket starts nothing new, or null when nothing is in the way. */
  const inTheWay = async (ticket: Ticket): Promise<string | null> => {
    const run = inFlight.get(ticket.id)
    let claim: Claim | null = null
    try {
      claim = await context.claims.get(engineActor(), ticket.id)
    } catch (error) {
      if (!(error instanceof EngineError && error.code === 'offline')) {
        throw error
      }
    }
    if (!claim) {
      return run
        ? `Nothing new started: the previous run is still closing (ticket ${ticket.status}). Launch again in a moment.`
        : null
    }
    const machines = await context.machines.list(engineActor())
    const name = machines.find((machine) => machine.id === claim.machineId)?.name ?? claim.machineId
    const which = `Nothing new started: run ${claim.claimNumber} on ${name}`
    if (run?.awaitingApproval) {
      return `${which} is waiting for approval. Approve it, or cancel the ticket.`
    }
    if (run) {
      return `${which} is still in flight (ticket ${ticket.status}). Follow it, or cancel it before launching again.`
    }
    return `${which} still holds the ticket (ticket ${ticket.status}, claim expires ${claim.expiresAt} unless renewed). Wait for it, or cancel the ticket.`
  }

  /** False when the central database could not be asked. */
  const attempt = async (ticket: Ticket, host: Machine | undefined, machines: Machine[]) => {
    try {
      await dispatch(ticket, host, machines)
    } catch (error) {
      if (error instanceof EngineError && error.code === 'offline') {
        return false
      }
      // The claim synced first, so a refusal can mean the ticket was finished elsewhere.
      const current = await context.tickets.get(engineActor(host), ticket.id)
      if (PICKABLE.includes(current.status)) {
        throw error
      }
    }
    await context.db.query('DELETE FROM pending_launches WHERE ticket_id = $1', [ticket.id])
    return true
  }

  const hasRoom = () =>
    [...inFlight.values()].filter((run) => !run.awaitingApproval).length < options().maxConcurrent

  const tick = () =>
    exclusively(async () => {
      if (stopping) {
        return
      }
      const { host, machines } = await findHost(context, engineActor, options())
      const tickets = (await context.tickets.list(engineActor(host)))
        .filter((ticket) => PICKABLE.includes(ticket.status) && !inFlight.has(ticket.id))
        .sort((a, b) => b.priority - a.priority || a.number - b.number)
      await context.db.query(
        `DELETE FROM pending_launches WHERE ticket_id IN
           (SELECT id FROM tickets WHERE status <> ALL($1::text[]))`,
        [PICKABLE]
      )
      const rows = await context.db.query<{ ticket_id: Id }>(
        'SELECT ticket_id FROM pending_launches'
      )
      const launched = new Set(rows.map((row) => row.ticket_id))
      for (const ticket of tickets) {
        if (stopping) {
          return
        }
        // A launch that waited still means now, so the limit does not hold it back.
        if (!launched.has(ticket.id) && !hasRoom()) {
          continue
        }
        try {
          await attempt(ticket, host, machines)
        } catch (error) {
          console.error(`[dispatcher] could not dispatch ticket ${ticket.number}`, error)
        }
      }
    })

  const loop = async () => {
    try {
      await tick()
    } catch (error) {
      console.error('[dispatcher] tick failed', error)
    }
    if (!stopping) {
      timer = setTimeout(() => void loop(), options().intervalMs)
    }
  }

  return {
    async start() {
      options()
      stopping = false
      await loop()
    },

    async stop() {
      stopping = true
      clearTimeout(timer)
      await queue
      await Promise.all([...inFlight.values()].map((run) => run.done))
    },

    async launch(actor, ticketId) {
      // A runner starts agents on its own engine only, never on another member's computer.
      const elsewhere = actor.role === 'cloud-runner' && actor.machineId !== options().machineId
      if (actor.role === 'viewer' || elsewhere) {
        throw new EngineError('forbidden', `A ${actor.role} cannot launch tickets here`)
      }
      let started: Promise<void> | undefined
      const notStarted = await exclusively(async () => {
        if (stopping) {
          throw new EngineError('invalid', 'The engine is stopping')
        }
        let ticket = await context.tickets.get(actor, ticketId)
        if (inFlight.has(ticketId)) {
          return inTheWay(ticket)
        }
        if (['running', 'stopping', 'done', 'cancelled'].includes(ticket.status)) {
          throw new EngineError('invalid', `A ${ticket.status} ticket cannot be launched`)
        }
        // Asked before the reset below, so a launch that cannot run keeps the ticket's reason.
        const blocked = await inTheWay(ticket)
        if (blocked) {
          return blocked
        }
        if (ticket.status === 'waiting' || ticket.status === 'needs-owner') {
          ticket = await context.tickets.update(actor, ticketId, ticket.version, {
            status: 'open',
            reason: ''
          })
        }
        const { host, machines } = await findHost(context, engineActor, options())
        // Launch means now, so it does not queue behind the concurrency limit.
        if (!(await attempt(ticket, host, machines))) {
          await context.db.query(
            'INSERT INTO pending_launches (ticket_id) VALUES ($1) ON CONFLICT DO NOTHING',
            [ticket.id]
          )
        }
        started = inFlight.get(ticketId)?.started
        return null
      })
      // A caller reading the ticket next must not see it as still unstarted.
      await started
      return notStarted
    },

    adopt: (ticket) =>
      exclusively(async () => {
        const { machineId } = options()
        if (!machineId || stopping || inFlight.has(ticket.id) || !context.runner.adopt) {
          return
        }
        const actor = engineActor((await findHost(context, engineActor, options())).host)
        const lapsed = await takeBackRun(context, actor, ticket, machineId)
        if (lapsed) {
          follow({ actor, ...lapsed, readopt: true })
        }
      }),

    isRunning: (ticketId) => inFlight.has(ticketId),
    async waitingToSync() {
      const [row] = await context.db.query<{ waiting: number }>(
        `SELECT ((SELECT count(DISTINCT change_id) FROM outbox)
               + (SELECT count(*) FROM pending_launches))::int AS waiting`
      )
      return row.waiting
    }
  }
}
