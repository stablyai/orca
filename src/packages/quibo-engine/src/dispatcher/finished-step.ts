import type { Claim, RunOutcome, WorkflowStep } from '../contracts'
import type { Move, Position } from './position'
import { MAX_RETURNS, moveBack, moveOn } from './position-moves'
import { ANSWERS, readAnswers } from './reviewer'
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
  { summary, commit = null, delivered = null }: Extract<RunOutcome, { kind: 'done' }>,
  now: Date
): StepEnd {
  const step = steps[index]
  const at = now.toISOString()
  const { tested } = position
  if (!step.verdict) {
    // A step the workflow itself has after its test: testing its commits again would never end.
    const pushed = tested && delivered ? { ...tested, delivered, at } : tested
    const move = moveOn({ ...position, tested: pushed }, steps, index + 1)
    const answers = readAnswers(summary, position.note?.threads ?? [])
    if (answers.length > 0) {
      const text = `${step.name} answered ${answers.length} of ${position.note?.threads?.length} review threads`
      move.events.unshift({ type: ANSWERS, data: { text, step: step.name, answers } })
    }
    return { move, problem: null }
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
    const passed = { ...position, tested: { step: step.name, commit, delivered, at } }
    return { move: after(moveOn(passed, steps, index + 1)), problem: null }
  }
  const note = { from: 'report' as const, step: step.name, text: reason }
  const back = moveBack(position, steps, index, note, now)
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
