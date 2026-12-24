import { z } from 'zod'
import {
  EngineError,
  type Actor,
  type Dispatcher,
  type EngineContext,
  type Id,
  type Machine,
  type Ticket,
  type WorkflowStep
} from '../contracts'
import { findHost } from './host-room'
import { useMachineAllowance as consumeAllowance } from '../approvals'
import { followRun, type ClaimedTicket, type InFlight } from './follow-run'
import { createLaunch, PICKABLE } from './launch-ticket'
import { readPosition } from './position'
import { placeOf } from './position-moves'
import { SINGLE_STEP, takeBackRun } from './resume-point'
import { routeWorkflowless, routingSchema } from './routing'
import { loadWorkflowFiles, staleWorkflow } from './saved-workflows'
import { runAgentsOff } from '../workflows/rules'
import { configuredRemote } from '../reconciler/github'
import { createReviewerMessages, type ReviewerMessages } from '../reconciler/reviewer-messages'

const optionsSchema = z.strictObject({
  /** The machine this engine starts agents on; without it nothing runs. */
  machineId: z.string().optional(),
  secretNames: z.array(z.string()).optional(),
  intervalMs: z.number().int().positive().default(2000),
  unsentDir: z.string().optional(),
  maxConcurrent: z.number().int().positive().default(1),
  /** How long a launch waits for an earlier claim to be let go. */
  launchWaitMs: z.number().int().nonnegative().default(30_000),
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

export function createDispatcher(
  context: EngineContext,
  messages: ReviewerMessages = createReviewerMessages(context, configuredRemote(context))
): Dispatcher {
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

  /** Whether a live run waits for GitHub at the ticket's step. */
  const isFollowed = async (ticket: Ticket, steps: WorkflowStep[]): Promise<boolean> => {
    const position = await readPosition(context.db, ticket.id)
    const isCheck = position !== null && steps[placeOf(position, steps)]?.kind === 'check'
    return isCheck && (await context.claims.get(engineActor(), ticket.id)) !== null
  }

  /** 'held' when another live claim kept this ticket from starting. */
  const dispatch = async (
    picked: Ticket,
    host: Machine | undefined,
    machines: Machine[]
  ): Promise<'held' | void> => {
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
    // Another engine follows it: judging it here would replace what it says it waits for.
    if (ticket.status === 'waiting' && (await isFollowed(ticket, steps))) {
      return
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
    // A run that waited for an approval goes on, whatever happened to the files since.
    if (routing && picked.workflowName && ticket.status !== 'needs-approval') {
      const problem = await staleWorkflow(context, actor, routing)
      if (problem) {
        await hold('needs-owner', problem)
        return
      }
      steps = (await context.workflows.get(actor, picked.workflowName)).steps
    }
    const claim = await context.claims.claim(actor, ticket.id, host.id)
    if (!claim) {
      return 'held'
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
      messages,
      isStopping: () => stopping
    })

  /** 'offline' when the central database could not be asked. */
  const attempt = async (
    ticket: Ticket,
    host: Machine | undefined,
    machines: Machine[]
  ): Promise<'offline' | 'held' | void> => {
    let result: 'held' | void = undefined
    try {
      result = await dispatch(ticket, host, machines)
    } catch (error) {
      if (error instanceof EngineError && error.code === 'offline') {
        return 'offline'
      }
      // The claim synced first, so a refusal can mean the ticket was finished elsewhere.
      const current = await context.tickets.get(engineActor(host), ticket.id)
      if (PICKABLE.includes(current.status)) {
        throw error
      }
    }
    await context.db.query('DELETE FROM pending_launches WHERE ticket_id = $1', [ticket.id])
    return result
  }

  const launch = createLaunch({
    context,
    inFlight,
    exclusively,
    engineActor,
    isStopping: () => stopping,
    machineId: () => options().machineId,
    waitMs: () => options().launchWaitMs,
    start: async (ticket) => {
      const { host, machines } = await findHost(context, engineActor, options())
      return attempt(ticket, host, machines)
    }
  })

  // An answered agent is at work whether or not there is room, so this can go over the limit.
  const hasRoom = () =>
    [...inFlight.values()].filter((run) => !run.waitingOn).length < options().maxConcurrent

  /** A ticket that waits for a slot is not judged again, so it would keep saying agents are off. */
  const correctOffReason = async (ticket: Ticket, host: Machine | undefined) => {
    if (!host?.runAgents || ticket.status !== 'waiting' || ticket.reason !== runAgentsOff(host)) {
      return
    }
    try {
      await context.tickets.update(engineActor(host), ticket.id, ticket.version, {
        reason: 'Waits for a free agent slot'
      })
    } catch (error) {
      console.error(`[dispatcher] could not update ticket ${ticket.number}`, error)
    }
  }

  const tick = () =>
    exclusively(async () => {
      if (stopping) {
        return
      }
      const { host, machines } = await findHost(context, engineActor, options())
      const tickets = (await context.tickets.list(engineActor(host)))
        .filter(
          (ticket) =>
            PICKABLE.includes(ticket.status) && !ticket.awaitingLaunch && !inFlight.has(ticket.id)
        )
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
          await correctOffReason(ticket, host)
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
      await exclusively(() => loadWorkflowFiles(context, engineActor(), options().routing))
      await loop()
    },

    async stop() {
      stopping = true
      clearTimeout(timer)
      await queue
      await Promise.all([...inFlight.values()].map((run) => run.done))
    },

    launch,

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
