import { expect, it } from 'vitest'
import { replayEval } from './eval-replay'

const key = { version: 1, suiteId: 'rollout' }
const attempt = {
  ...key,
  runId: 'run_example',
  taskId: 'task_example',
  dispatchId: 'ctx_after',
  workerOutcome: 'succeeded'
}
const zero = { id: 'zero', input: { bucket: 0, percent: 0 } }
const edge = { id: 'edge', input: { bucket: 1, percent: 1 } }
const inside = { id: 'inside', input: { bucket: 0, percent: 1 } }
const suite = {
  ...key,
  cases: [
    { ...zero, expected: false },
    { ...edge, expected: false, heldOut: true },
    { ...inside, expected: true }
  ]
}

it('keeps missing and errored cases in the denominator, even after a passing baseline', () => {
  const result = replayEval(
    suite,
    {
      ...attempt,
      observations: [
        { ...inside, error: 'timeout' },
        { ...zero, actual: false }
      ]
    },
    {
      ...attempt,
      dispatchId: 'ctx_before',
      observations: [
        { ...inside, actual: true },
        { ...edge, actual: false },
        { ...zero, actual: false }
      ]
    }
  )
  expect(result).toMatchObject({
    workerOutcome: 'succeeded',
    acceptance: 'incomplete',
    summary: { total: 3, passed: 1, failed: 0, missing: 1, error: 1 },
    heldOut: { total: 1, passed: 0, missing: 1 },
    changes: { gained: 0, lost: 2 },
    cases: [
      { id: 'zero', verdict: 'passed', actual: false },
      { id: 'edge', verdict: 'missing', baseline: { verdict: 'passed', actual: false } },
      { id: 'inside', verdict: 'error', error: 'timeout' }
    ]
  })
})

it('rejects ambiguous or stale evidence before it can earn credit', () => {
  const first = { ...zero, actual: true }
  const corrected = { ...zero, actual: false }
  const after = { ...attempt, observations: [corrected] }
  expect(() => replayEval(suite, { ...attempt, observations: [first, corrected] })).toThrow(
    'Duplicate case'
  )
  expect(() =>
    replayEval(suite, after, { ...attempt, observations: [{ ...corrected, input: edge.input }] })
  ).toThrow('mismatched input')
})

it('never fills a retry gap with evidence from a sibling or an ambiguous Dispatch', () => {
  const target = { runId: attempt.runId, taskId: attempt.taskId, dispatchId: attempt.dispatchId }
  const retry = { ...attempt, observations: [] }
  const sibling = {
    ...attempt,
    taskId: 'task_other',
    dispatchId: 'ctx_other',
    observations: [{ ...edge, actual: false }]
  }
  const replay = (data: unknown) => replayEval(suite, data, undefined, { target })
  expect(replay([sibling, retry]).summary).toEqual({
    total: 3,
    passed: 0,
    failed: 0,
    missing: 3,
    error: 0
  })
  expect(() => replay([sibling, { ...retry, runId: 'run_other' }])).toThrow('No matching')
  expect(() => replay([retry, { ...retry, taskId: 'task_other' }])).toThrow('Duplicate Dispatch')
  expect(() => replayEval(suite, retry, sibling)).toThrow('--allow-cross-task')
  expect(() =>
    replayEval(suite, [retry, sibling], { ...sibling, taskId: retry.taskId }, { target })
  ).toThrow('Conflicting baseline')
})
