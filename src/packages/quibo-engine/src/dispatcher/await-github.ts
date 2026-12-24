import type { EngineContext, TicketStatus, WorkflowStep } from '../contracts'
import { readGithubState } from '../tickets/ticket-facts'
import type { ClaimedRun } from './claimed-run'
import { noReturnsLeft } from './finished-step'
import { githubVerdict, hasPullRequest, mergeOf, type GithubVerdict } from './github-verdict'
import type { Move, Position } from './position'
import { mergeStepAt, moveBack, moveMerged, moveOn, moveToRetest, skipStep } from './position-moves'
import { createReviewerFollower } from './follow-reviewer'
import { reviewerThreads } from './reviewer'
import type { Outage } from './through-outage'
import { setTicketStatusWhileClaimed } from './ticket-status'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type GithubGate = {
  index: number
  position: Position
  claimLost: () => boolean
  online: Outage
  held: <T>(write: () => Promise<T>) => Promise<T | false>
  finish: (status: TicketStatus | null, reason: string, move?: Move) => Promise<boolean>
  /** Called once the ticket's status shows the wait. */
  onShown: () => void
}

const NO_PULL_REQUEST = 'the ticket has no pull request'

/** Requests for changes that a return from this step already put in an agent's note. */
async function passedOnBy(
  context: EngineContext,
  { actor, ticket }: ClaimedRun,
  step: WorkflowStep
): Promise<Set<string>> {
  const history = await context.tickets.history(actor, ticket.id)
  return new Set(
    history
      .filter(({ type, data }) => type === 'step.returned' && data.step === step.name)
      .flatMap(({ data }) => (Array.isArray(data.reviews) ? data.reviews.map(String) : []))
  )
}

/**
 * Reads what the reconciler stored, never GitHub itself, until that decides something. The run
 * keeps its claim but no place in the queue.
 */
async function awaitVerdict(
  context: EngineContext,
  run: ClaimedRun,
  { index, position, claimLost, online, held, onShown }: GithubGate
): Promise<Exclude<GithubVerdict, { kind: 'wait' | 'ask' | 'answer' }> | 'abandoned'> {
  const { actor, ticket, claim, steps } = run
  const step = steps[index]
  const status = step.kind === 'person' ? 'needs-approval' : 'waiting'
  const arrivedAt = context.clock.now()
  let shown = false
  const following = step.reviewer
    ? createReviewerFollower(context, run, step.reviewer, step.name, { position, online, held })
    : null
  run.setWaitingOn('github')
  try {
    for (;;) {
      const current = await online(() => context.tickets.get(actor, ticket.id))
      const moved = shown && (current.status === 'open' || current.status === 'needs-owner')
      if (
        run.isStopping() ||
        claimLost() ||
        moved ||
        current.status === 'stopping' ||
        current.status === 'cancelled'
      ) {
        return 'abandoned'
      }
      const state = await online(() => readGithubState(context.db, ticket.id))
      const passedOn = state?.review?.changes.length
        ? await online(() => passedOnBy(context, run, step))
        : new Set<string>()
      const now = context.clock.now()
      const look = { state, position, steps, index, arrivedAt, now, passedOn }
      const reviewer = state && (await following?.look(state))
      let verdict = githubVerdict({ ...look, ...(reviewer ? { reviewer } : {}) })
      if (state && following && (verdict.kind === 'ask' || verdict.kind === 'answer')) {
        verdict = await following.write(state, verdict)
      }
      if (verdict.kind === 'ask' || verdict.kind === 'answer') {
        throw new Error('Only a step with a reviewer can write to one')
      }
      if (verdict.kind !== 'wait') {
        return verdict
      }
      const ours = await held(() =>
        setTicketStatusWhileClaimed(
          context,
          actor,
          claim,
          status,
          verdict.reason,
          (before) => !(shown && (before === 'open' || before === 'needs-owner'))
        )
      )
      if (!ours) {
        return 'abandoned'
      }
      shown = true
      onShown()
      run.reportStarted()
      await sleep(run.pollMs)
    }
  } finally {
    run.setWaitingOn(null)
  }
}

/** Whether GitHub now decides about a person step whose approval the run was waiting for. */
export async function githubTakesOver(
  context: EngineContext,
  { ticket, steps }: ClaimedRun,
  position: Position,
  index: number
): Promise<boolean> {
  const merge = mergeStepAt(steps)
  if (index > merge) {
    return false
  }
  const state = await readGithubState(context.db, ticket.id)
  return index === merge ? hasPullRequest(state, position) : mergeOf(state, position) !== null
}

/**
 * What GitHub makes of the step at `index`: a move that is still to be stored, 'stopped', or
 * 'ordinary' when the step is an agent's or the owner's to do.
 */
export async function githubStep(
  context: EngineContext,
  run: ClaimedRun,
  gate: GithubGate
): Promise<Move | 'ordinary' | 'stopped'> {
  const { ticket, project, steps } = run
  const { index, position, online, finish } = gate
  const step = steps[index]
  const merge = mergeStepAt(steps)
  if (index <= merge) {
    const merged = mergeOf(await online(() => readGithubState(context.db, ticket.id)), position)
    if (merged) {
      return moveMerged(position, steps, merged)
    }
  }
  if (step.requires === 'merge' && !position.merged) {
    return skipStep(position, steps, index, 'there was no merge')
  }
  if (step.kind !== 'check' && index !== merge) {
    return 'ordinary'
  }
  // Without a repository there is nothing to ask GitHub about.
  const verdict = project.repo
    ? await awaitVerdict(context, run, gate)
    : ({ kind: 'no-pull-request' } as const)
  if (verdict === 'abandoned') {
    return 'stopped'
  }
  switch (verdict.kind) {
    case 'merged':
      return merge === -1
        ? moveOn(position, steps, index + 1)
        : moveMerged(position, steps, verdict.merged)
    case 'passed':
      return moveOn(position, steps, index + 1)
    case 'no-pull-request':
      return index === merge ? 'ordinary' : skipStep(position, steps, index, NO_PULL_REQUEST)
    case 'closed':
    case 'silent':
      await finish('needs-owner', verdict.reason)
      return 'stopped'
    case 'outdated': {
      const retest = moveToRetest(position, steps, index, verdict.head, context.clock.now())
      if (!retest) {
        await finish(
          'needs-owner',
          `The pull request got new commits after the PASS of ${position.tested?.step}, and the workflow no longer has that step`
        )
      }
      return retest ?? 'stopped'
    }
    case 'failed': {
      const { why, note, reviews } = verdict
      const state = await online(() => readGithubState(context.db, ticket.id))
      const threads = reviewerThreads(state?.review?.threads ?? null, step.reviewer)
      const back = moveBack(
        position,
        steps,
        index,
        { from: 'github', step: step.name, text: note, threads: threads.map(({ id }) => id) },
        context.clock.now(),
        why,
        { reviews }
      )
      if (!back) {
        const reason = step.returnsTo ? noReturnsLeft(step.name, why) : `${step.name} ${why}`
        await finish('needs-owner', reason)
      }
      return back ?? 'stopped'
    }
  }
}
