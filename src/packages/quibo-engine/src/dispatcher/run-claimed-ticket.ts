import {
  CLAIM_HEARTBEAT_MS,
  type EngineContext,
  type RunFailure,
  type RunRequest,
  type RunSession,
  type Ticket,
  type WorkflowStep
} from '../contracts'
import { cloudBudgetRefusal } from '../budget'
import { countPersonReopens, setTicketStatusWhileClaimed } from './ticket-status'
import { resultOf } from './run-result'
import { throughOutage } from './through-outage'
import { flagDroppedResult } from '../sync/dropped-result'
import { keepUnsent, postNotes } from './unsent'
import { positionedPoint } from './resume-point'
import type { Move, Position } from './position'
import { moveOn } from './position-moves'
import { endOfStep, type StepEnd } from './finished-step'
import { messagesFromPeople } from './ticket-messages'
import { promptSections } from './verdict'
import { recordCost, stepRecordId } from './step-records'
import { explainError, reasonLine, unexplained } from './stop-report'
import { passGates } from './pass-gates'
import { holdClaim } from './hold-claim'
import { cleanUp, releaseClaim } from './clean-up'
import { followAgent } from './await-answer'
import type { ClaimedRun } from './claimed-run'
import { startAgent } from './left-waits'

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Runs every step under one claim, keeping it alive, and records the result. */
export async function runClaimedTicket(context: EngineContext, run: ClaimedRun): Promise<void> {
  const { actor, ticket, claim } = run
  let claimLost = false
  let keepClaim = false
  let session: RunSession | null = null
  let stepRunning = false
  let budgetStop: string | null = null
  // Once the ticket shows this run, finding it open again means a person reopened it.
  let shown = false
  let reopenStopped: RunSession | null = null
  /** Forgets the on-disk copy of a result, once the database has it. */
  let sent = () => {}
  let dropped = false
  let waitOver = false
  /** Where the ticket is, as last stored; null in workflows without step kinds. */
  let position: Position | null = null
  /** Handed to triage once the claim is let go, so a requeue is not refused by our own lease. */
  let escalation: RunFailure | null = null
  // A run that outlives a short database outage keeps the work its agent already did.
  const online = throughOutage(run.pollMs, () => claimLost || run.isStopping())

  const loseClaim = async () => {
    claimLost = true
    // Someone else may own the ticket now, so this agent must not carry on.
    if (session) {
      await context.runner.stop(session)
    }
  }
  const budgetRefusal = () => cloudBudgetRefusal(context.db, ticket.id, claim.machineId)
  // Other tickets spend the same budgets, so a step already running can run out too.
  const stopIfBudgetUsedUp = async () => {
    if (!stepRunning || budgetStop) {
      return
    }
    budgetStop = await budgetRefusal()
    if (budgetStop && session) {
      await context.runner.stop(session)
    }
  }
  const { renewClaim, held } = holdClaim(context, run, online, () => claimLost, loseClaim)
  const heartbeat = setInterval(() => {
    stopIfBudgetUsedUp().catch((error: unknown) => {
      console.error(`[dispatcher] budget check for ticket ${ticket.number} failed`, error)
    })
    renewClaim().catch((error: unknown) => {
      console.error(`[dispatcher] heartbeat for ticket ${ticket.number} failed`, error)
    })
  }, CLAIM_HEARTBEAT_MS)

  const stopIfReopened = async () => {
    const live = session
    if (!stepRunning || !live || live === reopenStopped) {
      return
    }
    if ((await context.tickets.get(actor, ticket.id)).status === 'open') {
      reopenStopped = live
      await context.runner.stop(live)
    }
  }
  const watch = setInterval(() => {
    stopIfReopened().catch((error: unknown) => {
      console.error(`[dispatcher] status check for ticket ${ticket.number} failed`, error)
    })
  }, run.pollMs)

  // An agent that may still be alive needs a person even if the ticket was reopened.
  const finish = async (status: Ticket['status'] | null, reason: string, move?: Move | null) => {
    const written = await held(() =>
      setTicketStatusWhileClaimed(
        context,
        actor,
        claim,
        status,
        reason,
        (current) => !(shown && !keepClaim && current === 'open'),
        move
      )
    )
    dropped ||= written === false
    if (written && move) {
      position = move.position
    }
    return written
  }

  const requestFor = (
    current: Ticket,
    step: WorkflowStep,
    round = position?.round
  ): RunRequest => ({
    ticket: current,
    project: run.project,
    step,
    claimNumber: claim.claimNumber,
    ...(round ? { round } : {}),
    memberId: actor.memberId,
    reportWaiting: async (reason) => {
      await finish('running', reason)
    },
    holdsClaim: async () => {
      await renewClaim()
      return !claimLost && online(() => context.claims.holds(actor, claim))
    }
  })

  try {
    const reopensAtStart = await online(() => countPersonReopens(context, actor, ticket.id))
    const point = await online(() => positionedPoint(context, run, requestFor))
    if (!point) {
      // Left to lapse again: an agent may be alive, so recovery must keep seeing the claim.
      keepClaim = true
      return
    }
    const { startAt } = point
    if (point.lostGate) {
      await finish('needs-owner', point.lostGate)
      return
    }
    position = point.position
    if (point.move && !(await finish(null, '', point.move))) {
      return
    }
    let { adopted } = point
    let first = true
    /** The last step's own end, stored together with the done status. */
    let finished: Move | null = null
    let next = startAt
    for (let index = startAt; index < run.steps.length; index = next) {
      next = index + 1
      const step = run.steps[index]
      const atStart = first
      first = false
      const gate = adopted
        ? 'work'
        : await passGates(context, run, {
            index,
            resuming: atStart && point.resuming,
            // An approval decided after the lease ran out also leaves the ticket open.
            startedOpen: atStart && ticket.status === 'open',
            position,
            reopensAtStart,
            claimLost: () => claimLost,
            online,
            held,
            finish,
            setShown: (value) => (shown = value)
          })
      if (gate === 'stopped' || gate === 'parked') {
        return
      }
      if (gate !== 'work') {
        ;({ next, finished } = gate)
        continue
      }
      const usedUp = adopted ? null : await online(budgetRefusal)
      if (usedUp) {
        await finish('needs-owner', usedUp)
        return
      }
      // Taken back while it waits: the ticket stays in Needs you until the agent goes on.
      const waits = adopted !== null && ticket.status === 'needs-owner'
      const ours = waits || (await finish('running', ''))
      shown = true
      run.reportStarted()
      const current = await online(() => context.tickets.get(actor, ticket.id))
      if (!ours || (!waits && current.status !== 'running')) {
        return
      }
      const messages = await online(() => messagesFromPeople(context, actor, ticket.id))
      stepRunning = !waits
      budgetStop = null
      const request = {
        ...requestFor(current, step),
        ...promptSections(position, claim, step, index, messages)
      }
      session = adopted ?? (await startAgent(context, actor, request))
      adopted = null
      // A claim or budget lost while the agent was launching found no session to stop.
      if (claimLost || budgetStop) {
        await context.runner.stop(session)
        if (budgetStop) {
          await finish('needs-owner', budgetStop)
        }
        return
      }
      const outcome = await followAgent(
        context,
        { run, index, round: position?.round, session, held, claimLost: () => claimLost },
        waits,
        (working) => (stepRunning = working)
      )
      if (outcome === 'over' || outcome === 'left') {
        keepClaim = outcome === 'left'
        waitOver = true
        return
      }
      // An unknown agent may still be alive: keep the claim so nothing starts a second one.
      keepClaim = outcome.kind === 'unknown'
      const stoppedByUs = claimLost || budgetStop !== null || session === reopenStopped
      const result = await resultOf(context, actor, session, outcome, stoppedByUs, budgetStop)
      let { failed } = result
      const end: StepEnd | null =
        position && outcome.kind === 'done'
          ? endOfStep(position, run.steps, index, claim, outcome, context.clock.now())
          : null
      if (end?.problem) {
        failed = { status: 'needs-owner', reason: end.problem }
      } else if (end) {
        next = end.move.position.stepIndex
      }
      const { claimNumber } = claim
      const comment = result.notes.trim()
        ? {
            id: stepRecordId(ticket.id, claimNumber, index, 'comment', position?.round),
            body: result.notes
          }
        : undefined
      const last = next >= run.steps.length
      if (!claimLost) {
        const status = failed ?? (last ? { status: 'done' as const, reason: '' } : undefined)
        const result = { actor, claim, status, move: end?.move, comment, keepClaim }
        sent = keepUnsent(context, { kind: 'result', ...result })
      }
      await recordCost(context, run, index, outcome, position?.round)
      // Before the status, so a ticket never waits on its owner without saying what for.
      if (comment) {
        await postNotes(context, actor, ticket.id, comment, held, () => claimLost)
      }
      if (failed) {
        const written = await finish(failed.status, failed.reason, end?.move)
        sent()
        if (written && !budgetStop) {
          const { reason } = failed
          const failure = { ticketId: ticket.id, step: step.name, reason, session }
          escalation = unexplained(outcome, { ...failure, mayRequeue: !keepClaim })
        }
        return
      }
      if (last) {
        finished = end?.move ?? null
      } else {
        const moved = !end || (await finish(null, '', end.move))
        sent()
        if (!moved) {
          return
        }
      }
    }
    // Another machine's ticket now: keep our workspace, its work was never accepted.
    if (position && !finished) {
      finished = moveOn(position, run.steps, run.steps.length)
    }
    const accepted = await finish('done', '', finished)
    sent()
    if (accepted) {
      await cleanUp(context, ticket, session)
    }
  } catch (error) {
    console.error(`[dispatcher] ticket ${ticket.number} failed`, error)
    const reason = reasonLine(`The run failed: ${messageOf(error)}`)
    if (!claimLost) {
      await explainError(context, actor, ticket, session, messageOf(error), held)
    }
    if (await finish('needs-owner', reason)) {
      // An agent may still be working when the engine itself threw: triage only diagnoses.
      escalation = {
        ticketId: ticket.id,
        step: null,
        kind: 'error',
        reason,
        session,
        mayRequeue: false
      }
    }
    sent()
  } finally {
    // Before the claim is let go, so no new agent is in the workspace yet.
    if (session && !keepClaim && !claimLost && !run.isStopping()) {
      await context.runner.stopLeftovers?.(session)
    }
    clearInterval(heartbeat)
    clearInterval(watch)
    run.reportStarted()
    await flagDroppedResult(context, actor, claim, 'result', !waitOver && (claimLost || dropped))
    if (!claimLost && !keepClaim) {
      await online(() => releaseClaim(context, actor, claim))
    }
    if (escalation && !claimLost) {
      context.triage?.escalate(escalation, ticket.workflowName)
    }
  }
}
