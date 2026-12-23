import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { derivePRCheckStatus } from '../../../../shared/source-control/checks/pr-check-status'
import { getPRChecksObservation } from './get-pr-checks'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ghExecFileAsync: vi.fn()
}))
vi.mock('../../api/rate-limit', () => ({
  noteRepositoryRateLimitSpend: vi.fn(),
  repositoryRateLimitGuard: () => ({ blocked: false }),
  spendsSharedGitHubComQuota: () => false
}))

const headSha = 'a'.repeat(40)

function connection(nodes: unknown[], endCursor: string | null) {
  return { nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } }
}

function response(commit: Record<string, unknown>) {
  return {
    stdout: JSON.stringify({
      data: {
        repository: {
          pullRequest: { number: 42, headRefOid: headSha, commits: { nodes: [{ commit }] } }
        }
      }
    }),
    stderr: ''
  }
}

it('returns detailed rows and a complete summary when checks and suites span multiple pages', async () => {
  const build = {
    __typename: 'CheckRun',
    name: 'Build',
    status: 'COMPLETED',
    conclusion: 'SUCCESS',
    checkSuite: { databaseId: 7 }
  }
  vi.mocked(ghExecFileAsync)
    .mockResolvedValueOnce(
      response({
        oid: headSha,
        statusCheckRollup: { contexts: connection([build], 'checks-2') },
        checkSuites: connection([{ databaseId: 7, conclusion: 'ACTION_REQUIRED' }], 'suites-2')
      })
    )
    .mockResolvedValueOnce(
      response({
        oid: headSha,
        statusCheckRollup: {
          contexts: connection(
            [
              {
                ...build,
                databaseId: 37,
                name: 'Integration tests',
                conclusion: 'FAILURE',
                detailsUrl: 'https://ci.example.org/results/37',
                checkSuite: { databaseId: 7, workflowRun: { databaseId: 81 } }
              }
            ],
            null
          )
        }
      })
    )
    .mockResolvedValueOnce(
      response({
        oid: headSha,
        checkSuites: connection(
          [{ databaseId: 8, conclusion: 'ACTION_REQUIRED', app: { name: 'GitHub Actions' } }],
          null
        )
      })
    )

  const result = await getPRChecksObservation('/repo', 42, headSha, {
    owner: 'acme',
    repo: 'widgets',
    host: 'github.com'
  })
  expect(result.checks).toMatchObject([
    { name: 'Build', conclusion: 'success' },
    {
      name: 'Integration tests',
      conclusion: 'failure',
      url: 'https://ci.example.org/results/37',
      checkRunId: 37,
      workflowRunId: 81,
      observedHeadSha: headSha
    },
    { name: 'GitHub Actions #8', conclusion: 'action_required' }
  ])
  expect(result.summary?.value).toEqual({
    state: 'failure',
    total: 3,
    passed: 1,
    failed: 1,
    cancelled: 0,
    pending: 1,
    actionRequired: 1,
    neutral: 0
  })
})

it('keeps only the newest run when cancel-in-progress supersedes a run of the same check', async () => {
  const run = (databaseId: number, conclusion: string) => ({
    __typename: 'CheckRun',
    name: 'PR checks',
    databaseId,
    status: 'COMPLETED',
    conclusion,
    checkSuite: {
      databaseId: databaseId + 1000,
      workflowRun: {
        databaseId: databaseId + 2000,
        event: 'pull_request',
        workflow: { databaseId: 5 }
      }
    }
  })
  vi.mocked(ghExecFileAsync).mockResolvedValueOnce(
    response({
      oid: headSha,
      statusCheckRollup: {
        contexts: connection([run(101, 'SUCCESS'), run(100, 'CANCELLED')], null)
      },
      checkSuites: connection([], null)
    })
  )
  const result = await getPRChecksObservation('/repo', 42, headSha, {
    owner: 'acme',
    repo: 'widgets',
    host: 'github.com'
  })
  expect(result.checks).toMatchObject([
    { name: 'PR checks', conclusion: 'success', checkRunId: 101 }
  ])
  expect(result.summary?.value).toMatchObject({
    state: 'success',
    total: 1,
    failed: 0,
    cancelled: 0
  })
})

// A failing `test` status must not hide behind a passing `test` run; a mirrored `lint` status stays one row.
const sameNameRows = [
  { name: 'test', conclusion: 'success' },
  { name: 'lint', conclusion: 'success' },
  { name: 'test', conclusion: 'failure' }
]

it('GraphQL keeps a status that reports worse than its same-name check run', async () => {
  const run = (name: string) => ({
    __typename: 'CheckRun',
    name,
    status: 'COMPLETED',
    conclusion: 'SUCCESS',
    checkSuite: { databaseId: 7 }
  })
  const status = (context: string, state: string) => ({
    __typename: 'StatusContext',
    context,
    state
  })
  vi.mocked(ghExecFileAsync).mockResolvedValueOnce(
    response({
      oid: headSha,
      statusCheckRollup: {
        contexts: connection(
          [run('test'), run('lint'), status('test', 'FAILURE'), status('lint', 'SUCCESS')],
          null
        )
      },
      checkSuites: connection([], null)
    })
  )
  const result = await getPRChecksObservation('/repo', 42, headSha, {
    owner: 'acme',
    repo: 'widgets',
    host: 'github.com'
  })
  expect(result.checks).toMatchObject(sameNameRows)
  expect(result.summary?.value.state).toBe('failure')
  expect(derivePRCheckStatus(result.checks)).toBe('failure')
})

it('REST keeps a status that reports worse than its same-name check run', async () => {
  const page = (field: string, rows: unknown[]) => ({
    stdout: JSON.stringify({ total_count: rows.length, [field]: rows }),
    stderr: ''
  })
  vi.mocked(ghExecFileAsync)
    .mockRejectedValueOnce(new Error('graphql unavailable'))
    .mockResolvedValueOnce(
      page('check_runs', [
        { name: 'test', status: 'completed', conclusion: 'success' },
        { name: 'lint', status: 'completed', conclusion: 'success' }
      ])
    )
    .mockResolvedValueOnce(
      page('statuses', [
        { context: 'test', state: 'failure' },
        { context: 'lint', state: 'success' }
      ])
    )
    .mockResolvedValueOnce(page('check_suites', []))
  const result = await getPRChecksObservation('/repo', 42, headSha, {
    owner: 'acme',
    repo: 'widgets',
    host: 'github.com'
  })
  expect(result.checks).toMatchObject(sameNameRows)
  expect(result.summary?.value.state).toBe('failure')
  expect(derivePRCheckStatus(result.checks)).toBe('failure')
})
