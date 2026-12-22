import { setTimeout as sleep } from 'node:timers/promises'
import { isAsking, type EngineContext, type RunOutcome, type RunSession } from '../contracts'
import type { ClaimedRun } from './claimed-run'
import { recordCost, stepRecordId } from './step-records'
import { outputOf, stopReport } from './stop-report'
import { setTicketStatusWhileClaimed } from './ticket-status'
import { postNotes } from './unsent'

type Wait = {
  run: ClaimedRun
  index: number
  /** Missing where the workflow keeps no position. */
  round?: number
  session: RunSession
  held: <T>(write: () => Promise<T>) => Promise<T | false>
  claimLost: () => boolean
}

/** Puts the question on the ticket; the run keeps its claim. Safe to repeat after a restart. */
async function ask(
  context: EngineContext,
  { run, index, round, session, held, claimLost }: Wait,
  outcome: Exclude<RunOutcome, { kind: 'done' }>,
  since: number
): Promise<void> {
  const { actor, ticket, claim } = run
  const { reason, comment } = stopReport(outcome, await outputOf(context.runner, session))
  // Its own id: the step's comment is still to come, and a second question is a new one.
  const id = stepRecordId(ticket.id, claim.claimNumber, index, `question ${since}`, round)
  await postNotes(context, actor, ticket.id, { id, body: comment }, held, claimLost)
  await held(() =>
    setTicketStatusWhileClaimed(
      context,
      actor,
      claim,
      'needs-owner',
      reason,
      (status) => status !== 'open'
    )
  )
  // Nothing releases the claim here, which is what otherwise sends the status to central at once.
  await context.refresh?.().catch(() => {})
}

/** Watches until the agent works again, is gone, or a person has moved the ticket. */
async function watch(
  context: EngineContext,
  { run, session, held, claimLost }: Wait
): Promise<'working' | 'gone' | 'moved' | 'left'> {
  const { actor, ticket, claim } = run
  let failing = false
  for (;;) {
    if (run.isStopping()) {
      return 'left'
    }
    try {
      const { status } = await context.tickets.get(actor, ticket.id)
      if (claimLost() || status !== 'needs-owner') {
        return 'moved'
      }
      const answer = await context.runner.answer?.(session)
      if (answer === 'gone') {
        return 'gone'
      }
      if (answer === 'moved-on') {
        // Only over the question itself: whatever a person made of the ticket since then stands.
        const resumed = await held(() =>
          setTicketStatusWhileClaimed(
            context,
            actor,
            claim,
            'running',
            '',
            (current) => current === 'needs-owner'
          )
        )
        return resumed ? 'working' : 'moved'
      }
      failing = false
    } catch (error) {
      // An outage or a lapsed lease says nothing about the agent: look again.
      if (!failing) {
        console.error(`[dispatcher] could not check on waiting ticket ${ticket.number}`, error)
      }
      failing = true
    }
    await sleep(run.pollMs)
  }
}

/** Keeps the ticket in Needs you under this run's claim until its agent goes on or the wait ends. */
async function awaitAnswer(
  context: EngineContext,
  wait: Wait,
  /** Absent when an earlier engine already put the question on the ticket. */
  outcome?: RunOutcome
): Promise<'working' | 'over' | 'left'> {
  const { run, index, round, session, held, claimLost } = wait
  const { actor, ticket, claim } = run
  run.setWaitingOn('answer')
  try {
    if (outcome?.kind === 'blocked' && outcome.askedAt !== undefined) {
      await ask(context, wait, outcome, outcome.askedAt)
    }
    const end = await watch(context, wait)
    if (end === 'working' || end === 'left') {
      return end
    }
    // Settled before the claim goes, so the next run may close this agent and start its own.
    const unanswered = await context.runner.endWait?.(session)
    if (unanswered) {
      await recordCost(context, run, index, unanswered, round)
    }
    if (end === 'gone') {
      const id = stepRecordId(ticket.id, claim.claimNumber, index, 'question closed', round)
      const body =
        'The agent closed before it got an answer. Reopen the ticket to start a new agent.'
      await postNotes(context, actor, ticket.id, { id, body }, held, claimLost)
    }
    return 'over'
  } finally {
    run.setWaitingOn(null)
  }
}

/**
 * The agent's result, however often it asks something on the way. 'over' when a wait ended without
 * one; 'left' when the engine stops during a wait, whose claim the next engine has to find.
 */
export async function followAgent(
  context: EngineContext,
  wait: Wait,
  /** An earlier engine already put its question on the ticket. */
  alreadyWaiting: boolean,
  setWorking: (working: boolean) => void
): Promise<RunOutcome | 'over' | 'left'> {
  let asked = alreadyWaiting
  for (;;) {
    let outcome: RunOutcome | undefined
    if (!asked) {
      setWorking(true)
      outcome = await context.runner.outcome(wait.session)
      setWorking(false)
      if (!isAsking(outcome)) {
        return outcome
      }
    }
    asked = false
    const end = await awaitAnswer(context, wait, outcome)
    if (end !== 'working') {
      return end
    }
  }
}
