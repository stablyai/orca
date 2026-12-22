import {
  CLAIM_HEARTBEAT_MS,
  EngineError,
  type Actor,
  type Claim,
  type EngineContext,
  type Project,
  type RunFailure,
  type RunRequest,
  type RunSession,
  type Ticket,
  type WorkflowStep
} from '../contracts'
import { stripControls } from '../tickets/access'
import { cloudBudgetRefusal } from '../budget'
import { countPersonReopens, setTicketStatusWhileClaimed } from './ticket-status'
import { usageLimitPause } from './usage-limit'
import { throughOutage } from './through-outage'
import { flagDroppedResult } from '../sync/dropped-result'
import { keepUnsent, postNotes } from './unsent'
import { resumePoint } from './resume-point'
import { recordCost, stepRecordId } from './step-records'
import { explainError, outputOf, reasonLine, stopReport, waitsForPerson } from './stop-report'
import { awaitApproval } from './await-approval'

export type ClaimedRun = {
  actor: Actor
  ticket: Ticket
  claim: Claim
  project: Project
  steps: WorkflowStep[]
  pollMs: number
  /** The agent is already running from an earlier engine: take it back, start nothing. */
  readopt?: boolean
  isStopping: () => boolean
  /** Called once the ticket's status shows what this run is doing. */
  reportStarted: () => void
  /** A run waiting on a person does not take up a place in the queue. */
  setAwaitingApproval: (waiting: boolean) => void
}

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
  const ignoreLost = (error: unknown) => {
    if (!(error instanceof EngineError && error.code === 'claim-lost')) {
      throw error
    }
  }
  // After a long outage the lease has run out, but it stays ours until someone else claims.
  const hold = () =>
    context.claims.renew(actor, claim).then(
      () => {},
      async (error: unknown) => {
        if (!(error instanceof EngineError && error.code === 'claim-lost')) {
          throw error
        }
        await loseClaim()
      }
    )
  const renewClaim = () => hold().catch(() => {})
  /** Writes under a claim taken back first, in case recovery released it during an outage. */
  const held = <T>(write: () => Promise<T>) =>
    online(async () => {
      // Offline under central sync the claim cannot be reached, yet the local write must go on.
      const holdIfReachable = () =>
        hold().catch((error: unknown) => {
          if (!(error instanceof EngineError && error.code === 'offline')) {
            throw error
          }
        })
      await holdIfReachable()
      const written = claimLost ? false : await write()
      if (written !== false || claimLost) {
        return written
      }
      await holdIfReachable()
      return claimLost ? false : write()
    })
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
  const finish = async (status: Ticket['status'], reason: string) => {
    const written = await held(() =>
      setTicketStatusWhileClaimed(context, actor, claim, status, reason, shown && !keepClaim)
    )
    dropped ||= written === false
    return written
  }

  const requestFor = (current: Ticket, step: WorkflowStep): RunRequest => ({
    ticket: current,
    project: run.project,
    step,
    claimNumber: claim.claimNumber,
    memberId: actor.memberId,
    holdsClaim: async () => {
      await renewClaim()
      return !claimLost && online(() => context.claims.holds(actor, claim))
    }
  })

  try {
    const reopensAtStart = await online(() => countPersonReopens(context, actor, ticket.id))
    const point = await online(() => resumePoint(context, run, requestFor))
    if (!point) {
      // Left to lapse again: an agent may be alive, so recovery must keep seeing the claim.
      keepClaim = true
      return
    }
    const { startAt } = point
    let { adopted } = point
    for (const [index, step] of run.steps.entries()) {
      if (index < startAt) {
        continue
      }
      if (step.needsApproval && !adopted) {
        const resuming = index === startAt && ticket.status === 'needs-approval'
        const verdict = await awaitApproval(
          context,
          run,
          step,
          resuming,
          () => claimLost,
          online,
          held
        )
        if (verdict === 'abandoned') {
          return
        }
        if (verdict === 'rejected') {
          await finish('needs-owner', `The "${step.name}" step was rejected`)
          return
        }
        if ((await online(() => countPersonReopens(context, actor, ticket.id))) > reopensAtStart) {
          await finish('open', '')
          return
        }
        // An approval decided after the lease ran out also leaves the ticket open.
        shown = false
      }
      const usedUp = adopted ? null : await online(budgetRefusal)
      if (usedUp) {
        await finish('needs-owner', usedUp)
        return
      }
      const ours = await finish('running', '')
      shown = true
      run.reportStarted()
      const current = await online(() => context.tickets.get(actor, ticket.id))
      if (!ours || current.status !== 'running') {
        return
      }
      stepRunning = true
      budgetStop = null
      session = adopted ?? (await context.runner.start(requestFor(current, step)))
      adopted = null
      // A claim or budget lost while the agent was launching found no session to stop.
      if (claimLost || budgetStop) {
        await context.runner.stop(session)
        if (budgetStop) {
          await finish('needs-owner', budgetStop)
        }
        return
      }
      const outcome = await context.runner.outcome(session)
      stepRunning = false
      // An unknown agent may still be alive: keep the claim so nothing starts a second one.
      keepClaim = outcome.kind === 'unknown'
      // An agent this engine stopped itself has nothing to tell the owner.
      const stoppedByUs = claimLost || budgetStop !== null || session === reopenStopped
      const readable = !stoppedByUs && outcome.kind !== 'usage-limit'
      const report =
        outcome.kind === 'done'
          ? null
          : stopReport(outcome, readable ? await outputOf(context.runner, session) : null)
      let failed: { status: 'needs-owner' | 'waiting'; reason: string } | null = report && {
        status: 'needs-owner',
        reason: budgetStop ?? report.reason
      }
      if (outcome.kind === 'usage-limit' && actor.machineId) {
        const pause = usageLimitPause(outcome.resetsAt, context.clock.now(), outcome.resetZone)
        await context.machines.seen(actor, actor.machineId, { blockedReason: pause })
        // The ticket runs again after the reset, so the stalled agent must not stay around.
        await context.runner.stop(session)
        failed = budgetStop ? failed : { status: 'waiting', reason: pause }
      }
      const explains = failed?.status === 'needs-owner' && !stoppedByUs
      const notes =
        outcome.kind === 'done'
          ? stripControls(outcome.summary)
          : (explains && report?.comment) || ''
      const comment = notes.trim()
        ? { id: stepRecordId(run, index, 'comment'), body: notes }
        : undefined
      const last = index === run.steps.length - 1
      if (!claimLost) {
        const status = failed ?? (last ? { status: 'done' as const, reason: '' } : undefined)
        sent = keepUnsent(context, { kind: 'result', actor, claim, status, comment, keepClaim })
      }
      await recordCost(context, run, stepRecordId(run, index, 'spend'), outcome.cost)
      // Before the status, so a ticket never waits on its owner without saying what for.
      if (comment) {
        await postNotes(context, actor, ticket.id, comment, held, () => claimLost)
      }
      if (failed) {
        const written = await finish(failed.status, failed.reason)
        sent()
        // Usage limits and budgets are known cases with their own way back; the rest is unexplained.
        const { kind } = outcome
        if (written && !budgetStop && kind !== 'done' && kind !== 'usage-limit') {
          escalation = {
            ticketId: ticket.id,
            step: step.name,
            kind,
            reason: failed.reason,
            session,
            mayRequeue: !keepClaim && !waitsForPerson(outcome)
          }
        }
        return
      }
      if (!last) {
        sent()
      }
    }
    // Another machine's ticket now: keep our workspace, its work was never accepted.
    const accepted = await finish('done', '')
    sent()
    if (accepted && session) {
      // The ticket is done whatever happens here; the reconciler retries and flags kept work.
      await context.runner
        .cleanup(session)
        .catch((error) => console.error(`[dispatcher] cleanup of ${ticket.number} failed`, error))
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
    await flagDroppedResult(context, actor, claim, 'result', claimLost || dropped)
    if (!claimLost && !keepClaim) {
      // Renewed first: only a live claim can be released.
      await online(() =>
        context.claims
          .renew(actor, claim)
          .then(() => context.claims.release(actor, claim))
          .catch(ignoreLost)
      )
    }
    if (escalation && !claimLost) {
      context.triage?.escalate(escalation, ticket.workflowName)
    }
  }
}
