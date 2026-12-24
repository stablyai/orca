import { setTimeout as sleep } from 'node:timers/promises'
import {
  EngineError,
  type Actor,
  type Claim,
  type Dispatcher,
  type EngineContext,
  type Id,
  type Ticket
} from '../contracts'
import { liftLaunchHold } from '../auto-start'
import { refuseHeldElsewhere } from '../tickets/held-elsewhere'
import type { InFlight } from './follow-run'
import { mayReopenUnder, reopenReason } from './launch-options'

export const PICKABLE: Ticket['status'][] = ['open', 'waiting', 'needs-approval']

const LAUNCH_RETRY_MS = 250

/** What holds a ticket back from a new run, and what the person can do about it. */
type Obstacle = { claim: Claim | null; holder: string; advice: string }

type LaunchTry =
  | { kind: 'settled'; notStarted: string | null; started?: Promise<void> }
  | { kind: 'held' }

type LaunchDeps = {
  context: EngineContext
  inFlight: ReadonlyMap<Id, InFlight>
  exclusively: <T>(work: () => Promise<T>) => Promise<T>
  engineActor: () => Actor
  isStopping: () => boolean
  machineId: () => Id | undefined
  waitMs: () => number
  /** Claims and starts the ticket; says when the central database or another claim prevented it. */
  start: (ticket: Ticket) => Promise<'offline' | 'held' | void>
}

export function createLaunch(deps: LaunchDeps): Dispatcher['launch'] {
  const { context, inFlight, exclusively, engineActor, isStopping, machineId, waitMs, start } = deps

  /** What keeps this ticket from starting anew, or null when nothing does. */
  const inTheWay = async (ticket: Ticket): Promise<Obstacle | null> => {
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
        ? {
            claim,
            holder: 'the previous run',
            advice: `is still closing (ticket ${ticket.status}). Launch again in a moment.`
          }
        : null
    }
    const machines = await context.machines.list(engineActor())
    const name = machines.find((machine) => machine.id === claim.machineId)?.name ?? claim.machineId
    const holder = `run ${claim.claimNumber} on ${name}`
    if (run?.waitingOn === 'approval') {
      const advice = 'is waiting for approval. Approve it, or cancel the ticket.'
      return { claim, holder, advice }
    }
    if (run?.waitingOn === 'github') {
      const advice = `is at a step that waits for GitHub (${ticket.reason ?? ticket.status}). It goes on by itself.`
      return { claim, holder, advice }
    }
    const advice = run
      ? `is still in flight (ticket ${ticket.status}). Follow it, or cancel it before launching again.`
      : `still holds the ticket (ticket ${ticket.status}, claim expires ${claim.expiresAt} unless renewed). Wait for it, or cancel the ticket.`
    return { claim, holder, advice }
  }

  const claimCount = async (ticketId: Id): Promise<number> => {
    const [row] = await context.db.query<{ claim_number: number }>(
      'SELECT claim_number FROM tickets WHERE id = $1',
      [ticketId]
    )
    return row?.claim_number ?? 0
  }

  const queuedBehind = (holder: string) =>
    `Queued: ${holder} has not let go of the ticket yet. It starts once that claim is released and this engine has room.`

  /** One try at launching; 'held' while an earlier claim that should end soon is in the way. */
  const tryLaunch = async (
    actor: Actor,
    ticketId: Id,
    reason: string | null,
    lastTry: boolean
  ): Promise<LaunchTry> => {
    if (isStopping()) {
      throw new EngineError('invalid', 'The engine is stopping')
    }
    await refuseHeldElsewhere(context.db, ticketId)
    let ticket = await context.tickets.get(actor, ticketId)
    const reopen = () =>
      context.tickets.update(actor, ticketId, ticket.version, {
        status: 'open',
        reason: reason ?? ''
      })
    const finished = ticket.status === 'done' || ticket.status === 'cancelled'
    if (finished && reason === null) {
      throw new EngineError(
        'invalid',
        `A ${ticket.status} ticket cannot be launched. To reopen and launch it, pass --reopen --reason <text>`
      )
    }
    const busy = ticket.status === 'running' || ticket.status === 'stopping'
    if (busy && !inFlight.has(ticketId)) {
      throw new EngineError('invalid', `A ${ticket.status} ticket cannot be launched`)
    }
    // Asked before the reopening below, so a launch that cannot run keeps the ticket's reason.
    const obstacle = await inTheWay(ticket)
    if (obstacle) {
      const run = inFlight.get(ticketId)
      // Its run waits for an answer and lets go once the ticket is open again.
      const asks = ticket.status === 'needs-owner' && (!run || run.waitingOn === 'answer')
      if (asks && mayReopenUnder(actor, obstacle.claim)) {
        ticket = await reopen()
      }
      const parked = run?.waitingOn === 'github' && ticket.status === 'waiting'
      if (!busy && !parked && ticket.status !== 'needs-approval') {
        if (!lastTry) {
          return { kind: 'held' }
        }
        const queued = PICKABLE.includes(ticket.status)
        if (queued || (reason !== null && mayReopenUnder(actor, obstacle.claim))) {
          if (!queued) {
            await reopen()
          }
          return { kind: 'settled', notStarted: queuedBehind(obstacle.holder) }
        }
      }
      const notStarted = `Nothing new started: ${obstacle.holder} ${obstacle.advice}`
      return { kind: 'settled', notStarted }
    }
    if (ticket.awaitingLaunch) {
      await liftLaunchHold(context, actor, ticketId)
      ticket = await context.tickets.get(actor, ticketId)
    }
    if (finished || ticket.status === 'waiting' || ticket.status === 'needs-owner') {
      ticket = await reopen()
    }
    const claimsBefore = await claimCount(ticketId)
    // Launch means now, so it does not queue behind the concurrency limit.
    const result = await start(ticket)
    if (result === 'offline') {
      await context.db.query(
        'INSERT INTO pending_launches (ticket_id) VALUES ($1) ON CONFLICT DO NOTHING',
        [ticket.id]
      )
      const notStarted =
        'Queued: the central database cannot be reached. The ticket starts once it can.'
      return { kind: 'settled', notStarted }
    }
    if (result === 'held') {
      return lastTry
        ? { kind: 'settled', notStarted: queuedBehind('another run') }
        : { kind: 'held' }
    }
    if (!inFlight.has(ticketId) && (await claimCount(ticketId)) === claimsBefore) {
      // Agents are off, the budget is spent, or no computer may run it: the ticket says which.
      const { reason: held } = await context.tickets.get(actor, ticketId)
      return { kind: 'settled', notStarted: `Not started yet: ${held ?? 'nothing can run it now'}` }
    }
    return { kind: 'settled', notStarted: null, started: inFlight.get(ticketId)?.started }
  }

  return async (actor, ticketId, launchOptions) => {
    // A runner starts agents on its own engine only, never on another member's computer.
    const elsewhere = actor.role === 'cloud-runner' && actor.machineId !== machineId()
    if (actor.role === 'viewer' || elsewhere) {
      throw new EngineError('forbidden', `A ${actor.role} cannot launch tickets here`)
    }
    const reason = reopenReason(launchOptions)
    const deadline = performance.now() + waitMs()
    const claimsBefore = await claimCount(ticketId)
    for (let waited = false; ; waited = true) {
      const lastTry = performance.now() >= deadline
      const result = await exclusively(async (): Promise<LaunchTry> => {
        // While this waited, a tick or another engine may have started the ticket.
        if (waited && (await claimCount(ticketId)) > claimsBefore) {
          const started = inFlight.get(ticketId)?.started
          return { kind: 'settled', notStarted: null, started }
        }
        return tryLaunch(actor, ticketId, reason, lastTry)
      })
      if (result.kind === 'settled') {
        // A caller reading the ticket next must not see it as still unstarted.
        await result.started
        return result.notStarted
      }
      // Outside the queue, so other tickets keep starting meanwhile.
      await sleep(LAUNCH_RETRY_MS)
    }
  }
}
