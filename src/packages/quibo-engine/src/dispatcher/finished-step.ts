import type { Claim, RunOutcome, WorkflowStep } from '../contracts'
import { MAX_RETURNS, moveBack, moveOn, type Move, type Position } from './position'
import { reasonLine } from './stop-report'
import { readVerdict, verdictCode } from './verdict'

/** What a finished agent step leads to. With a `problem` the ticket stays there, for its owner. */
export type StepEnd = { move: Move; problem: string | null }

const stay = (position: Position): Position => ({ ...position, revision: position.revision + 1 })

export const noReturnsLeft = (step: string, why: string): string =>
  `The ticket already went back ${MAX_RETURNS} times, and ${step} ${why} again`

export function endOfStep(
  position: Position,
  steps: WorkflowStep[],
  index: number,
  claim: Claim,
  { summary, commit = null }: Extract<RunOutcome, { kind: 'done' }>
): StepEnd {
  const step = steps[index]
  const on = moveOn(position, steps, index + 1)
  if (!step.verdict) {
    return { move: on, problem: null }
  }
  const verdict = readVerdict(summary, verdictCode(claim, position.round, index))
  if (verdict.kind === 'unreadable') {
    const problem = `The report of ${step.name} ${verdict.problem}`
    const event = { type: 'step.verdict', data: { text: problem, step: step.name, verdict: null } }
    return { move: { position: stay(position), events: [event] }, problem }
  }
  const { kind, reason } = verdict
  const why = kind === 'FAIL' && reason ? `: ${reasonLine(reason)}` : ''
  const where = commit ? ` on commit ${commit.slice(0, 12)}` : ''
  const event = {
    type: 'step.verdict',
    data: {
      text: `${step.name} reported ${kind}${where}${why}`,
      step: step.name,
      verdict: kind,
      reason,
      commit
    }
  }
  const after = (move: Move): Move => ({ ...move, events: [event, ...move.events] })
  if (kind === 'PASS') {
    return { move: after(on), problem: null }
  }
  const back = moveBack(position, steps, index, { from: 'report', step: step.name, text: reason })
  if (back) {
    return { move: after(back), problem: null }
  }
  return {
    move: { position: stay(position), events: [event] },
    problem: step.returnsTo
      ? noReturnsLeft(step.name, `reported FAIL`) + why
      : `${step.name} reported FAIL${why}`
  }
}
