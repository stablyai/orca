import { describe, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { getPRCheckDetails } from './get-pr-check-details'
import type { PRCheckContext } from './pr-check-rollup'
import { withoutSupersededCheckRuns } from './pr-check-superseded-runs'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync: vi.fn() }))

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
})

describe('getPRCheckDetails annotations', () => {
  const warnings = (size: number) =>
    Array.from({ length: size }, (_, index) => ({
      annotation_level: 'warning',
      start_line: index + 1
    }))
  const failure = { annotation_level: 'failure', start_line: 101 }

  async function readAnnotations(
    status: string,
    count: number,
    readPage: (page: number, size: number) => unknown[]
  ) {
    vi.mocked(ghExecFileAsync).mockImplementation(async ([, path]) => {
      const query = new URLSearchParams(path.split('?')[1])
      const response = path.includes('/annotations')
        ? readPage(Number(query.get('page') ?? 1), Number(query.get('per_page')))
        : { status, output: { annotations_count: count } }
      return { stdout: JSON.stringify(response), stderr: '' }
    })
    const details = await getPRCheckDetails('/repo', {
      checkRunId: 202,
      prRepo: { host: 'github.com', owner: 'acme', repo: 'widgets' }
    })
    return details?.annotations
  }

  it('reads past a filtered row to the final failure while a running check reports zero', async () => {
    const rows = [null, ...warnings(100), failure]
    const annotations = await readAnnotations('in_progress', 0, (page, size) =>
      rows.slice((page - 1) * size, page * size)
    )
    expect(annotations?.[100]).toMatchObject({ annotationLevel: 'failure', startLine: 101 })
  })

  it('keeps the first page when the second page fails', async () => {
    let secondPageFailed = false
    const annotations = await readAnnotations('completed', 101, (page, size) => {
      if (page === 2) {
        secondPageFailed = true
        throw new Error('Service unavailable')
      }
      return warnings(size)
    })
    expect(secondPageFailed).toBe(true)
    expect(annotations?.[0]).toMatchObject({ annotationLevel: 'warning', startLine: 1 })
  })

  it('retries with 20 annotations per page after the first capture is truncated', async () => {
    const rows = [...warnings(20), failure]
    let truncated = false
    const annotations = await readAnnotations('completed', 21, (page, size) => {
      if (page === 1 && size > 20) {
        truncated = true
        throw Object.assign(new Error('Output truncated'), { outputTruncated: true })
      }
      return size === 20 ? rows.slice((page - 1) * size, page * size) : []
    })
    expect(truncated).toBe(true)
    expect(annotations?.[20]).toMatchObject({ annotationLevel: 'failure', startLine: 101 })
  })
})
