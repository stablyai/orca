import type { EngineContext, TicketStatus } from '../contracts'
import { githubStep } from './await-github'
import type { ClaimedRun } from './claimed-run'
import { passApproval } from './pass-approval'
import type { Move, Position } from './position'
import { moveOn } from './position-moves'
import type { Outage } from './through-outage'

type Gates = {
  index: number
  resuming: boolean
  startedOpen: boolean
  position: Position | null
  reopensAtStart: number
  claimLost: () => boolean
  online: Outage
  held: <T>(write: () => Promise<T>) => Promise<T | false>
  finish: (status: TicketStatus | null, reason: string, move?: Move) => Promise<boolean>
  /** Whether the ticket's status shows this run. */
  setShown: (shown: boolean) => void
}

/** `finished` is the last step's own end, stored together with the done status. */
type Onward = { next: number; finished: Move | null }

/**
 * Waits for GitHub or a person before the step at `index`. 'work' when its agent may start;
 * otherwise the run goes on at `next`, or has stopped.
 */
export async function passGates(
  context: EngineContext,
  run: ClaimedRun,
  gates: Gates
): Promise<'work' | 'stopped' | 'parked' | Onward> {
  const { steps } = run
  const { index, position, startedOpen, finish, setShown } = gates
  const step = steps[index]
  const isPersonStep = step.kind === 'person'
  if (position) {
    const decided = await githubStep(context, run, {
      ...gates,
      position,
      onShown: () => setShown(true)
    })
    if (decided === 'stopped') {
      return 'stopped'
    }
    if (decided !== 'ordinary') {
      const next = decided.position.stepIndex
      if (next >= steps.length) {
        return { next, finished: decided }
      }
      return (await finish(null, '', decided)) ? { next, finished: null } : 'stopped'
    }
  }
  if (!step.needsApproval && !isPersonStep) {
    return 'work'
  }
  const passed = await passApproval(context, run, gates)
  if (passed === 'stopped') {
    return 'stopped'
  }
  if (passed === 'parked') {
    return 'parked'
  }
  if (passed === 'superseded') {
    return { next: index, finished: null }
  }
  if (passed !== 'passed') {
    return { next: passed.position.stepIndex, finished: null }
  }
  setShown(isPersonStep && !startedOpen)
  if (!isPersonStep) {
    return 'work'
  }
  const next = index + 1
  const on = position && next < steps.length ? moveOn(position, steps, next) : null
  return !on || (await finish(null, '', on)) ? { next, finished: null } : 'stopped'
}
