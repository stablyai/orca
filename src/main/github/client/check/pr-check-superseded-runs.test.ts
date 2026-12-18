import { describe, expect, it } from 'vitest'
import type { PRCheckContext, PRCheckSuite } from './pr-check-rollup'
import { withoutSupersededCheckRuns } from './pr-check-superseded-runs'

function checkRun(
  databaseId: number,
  name: string,
  workflowRun: { id: number; workflow: number; event: string } | null,
  conclusion: 'SUCCESS' | 'FAILURE' | 'CANCELLED' = 'SUCCESS'
): PRCheckContext {
  return {
    __typename: 'CheckRun',
    name,
    databaseId,
    status: 'COMPLETED',
    conclusion,
    checkSuite: {
      databaseId: (workflowRun?.id ?? databaseId) + 1000,
      workflowRun: workflowRun && {
        databaseId: workflowRun.id,
        event: workflowRun.event,
        workflow: { databaseId: workflowRun.workflow }
      }
    }
  }
}

const ids = (contexts: PRCheckContext[]) =>
  contexts.map((context) => (context.__typename === 'CheckRun' ? context.databaseId : null))

describe('withoutSupersededCheckRuns', () => {
  it('keeps every same-named job of the newest workflow run, including failures', () => {
    const older = { id: 1, workflow: 5, event: 'pull_request' }
    const newer = { id: 2, workflow: 5, event: 'pull_request' }
    const { contexts } = withoutSupersededCheckRuns(
      [
        checkRun(10, 'test', older, 'CANCELLED'),
        checkRun(20, 'test', newer, 'SUCCESS'),
        checkRun(21, 'test', newer, 'FAILURE')
      ],
      []
    )
    expect(ids(contexts)).toEqual([20, 21])
  })

  it('picks the newest check run, not the newest workflow run, when an older run is re-run', () => {
    const rerun = { id: 1, workflow: 5, event: 'pull_request' }
    const cancelled = { id: 2, workflow: 5, event: 'pull_request' }
    const contexts = [
      checkRun(20, 'test', cancelled, 'CANCELLED'),
      checkRun(30, 'test', rerun, 'SUCCESS')
    ]
    expect(ids(withoutSupersededCheckRuns(contexts, []).contexts)).toEqual([30])
  })

  it('keeps runs that differ by event or workflow', () => {
    const contexts = [
      checkRun(10, 'test', { id: 1, workflow: 5, event: 'push' }, 'FAILURE'),
      checkRun(20, 'test', { id: 2, workflow: 5, event: 'pull_request' }),
      checkRun(30, 'test', { id: 3, workflow: 6, event: 'pull_request' }, 'FAILURE')
    ]
    expect(ids(withoutSupersededCheckRuns(contexts, []).contexts)).toEqual([10, 20, 30])
  })

  it('leaves non-Actions check runs and status contexts untouched', () => {
    const status: PRCheckContext = {
      __typename: 'StatusContext',
      context: 'test',
      state: 'FAILURE'
    }
    const contexts = [checkRun(10, 'test', null, 'FAILURE'), checkRun(20, 'test', null), status]
    expect(withoutSupersededCheckRuns(contexts, []).contexts).toEqual(contexts)
  })

  it('drops the suites of superseded workflow runs so they never read as pending approval', () => {
    const suites: PRCheckSuite[] = [
      { databaseId: 1001, conclusion: 'ACTION_REQUIRED' },
      { databaseId: 1002, conclusion: 'SUCCESS' },
      { databaseId: 1003, conclusion: 'ACTION_REQUIRED' }
    ]
    const result = withoutSupersededCheckRuns(
      [
        checkRun(10, 'test', { id: 1, workflow: 5, event: 'pull_request' }, 'CANCELLED'),
        checkRun(20, 'test', { id: 2, workflow: 5, event: 'pull_request' })
      ],
      suites
    )
    expect(result.suites.map((suite) => suite.databaseId)).toEqual([1002, 1003])
  })
})
