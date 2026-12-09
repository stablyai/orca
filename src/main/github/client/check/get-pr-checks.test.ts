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

function response(commit: Record<string, unknown>, number = 42) {
  return {
    stdout: JSON.stringify({
      data: {
        repository: {
          pullRequest: { number, headRefOid: headSha, commits: { nodes: [{ commit }] } }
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

it('REST surfaces completed zero-job failed check suites when check runs are empty', async () => {
  const page = (field: string, rows: unknown[]) => ({
    stdout: JSON.stringify({ total_count: rows.length, [field]: rows }),
    stderr: ''
  })
  const suites = [101, 102, 103, 104, 105, 106].map((id, index) => ({
    id,
    status: 'completed',
    conclusion: index === 5 ? 'startup_failure' : 'failure',
    latest_check_runs_count: 0,
    app: { name: 'GitHub Actions' }
  }))
  vi.mocked(ghExecFileAsync)
    .mockRejectedValueOnce(new Error('graphql unavailable'))
    .mockResolvedValueOnce(page('check_runs', []))
    .mockResolvedValueOnce(page('statuses', []))
    .mockResolvedValueOnce(page('check_suites', suites))

  const result = await getPRChecksObservation('/repo', 43, headSha, {
    owner: 'acme',
    repo: 'widgets',
    host: 'github.com'
  })
  expect(result.checks).toEqual(
    [101, 102, 103, 104, 105, 106].map((id) => ({
      name: `GitHub Actions #${id}`,
      status: 'completed',
      conclusion: 'failure',
      url: `https://github.com/acme/widgets/commits/${headSha}/checks#check-suite-${id}`,
      observedHeadSha: headSha
    }))
  )
  expect(result.summary?.value).toEqual({
    state: 'failure',
    total: 6,
    passed: 0,
    failed: 6,
    cancelled: 0,
    pending: 0,
    neutral: 0
  })
  expect(derivePRCheckStatus(result.checks)).toBe('failure')
})

it('GraphQL surfaces completed zero-job failed check suites in details and summary', async () => {
  vi.mocked(ghExecFileAsync).mockResolvedValueOnce(
    response(
      {
        oid: headSha,
        statusCheckRollup: { contexts: connection([], null) },
        checkSuites: connection(
          [
            {
              databaseId: 201,
              status: 'COMPLETED',
              conclusion: 'FAILURE',
              checkRuns: { totalCount: 0 },
              url: 'https://github.com/acme/widgets/actions/runs/9001',
              app: { name: 'GitHub Actions' }
            },
            {
              databaseId: 202,
              status: 'COMPLETED',
              conclusion: 'STARTUP_FAILURE',
              checkRuns: { totalCount: 0 },
              url: null,
              app: { name: 'GitHub Actions' }
            }
          ],
          null
        )
      },
      44
    )
  )

  const result = await getPRChecksObservation('/repo', 44, headSha, {
    owner: 'acme',
    repo: 'widgets',
    host: 'github.com'
  })
  expect(result.checks).toEqual([
    {
      name: 'GitHub Actions #201',
      status: 'completed',
      conclusion: 'failure',
      url: 'https://github.com/acme/widgets/actions/runs/9001',
      observedHeadSha: headSha
    },
    {
      name: 'GitHub Actions #202',
      status: 'completed',
      conclusion: 'failure',
      url: `https://github.com/acme/widgets/commits/${headSha}/checks#check-suite-202`,
      observedHeadSha: headSha
    }
  ])
  expect(result.summary?.value).toEqual({
    state: 'failure',
    total: 2,
    passed: 0,
    failed: 2,
    cancelled: 0,
    pending: 0,
    neutral: 0
  })
  expect(derivePRCheckStatus(result.checks)).toBe('failure')
})

it('REST excludes unknown, nonzero, incomplete, and represented suites while keeping action_required pending', async () => {
  const page = (field: string, rows: unknown[]) => ({
    stdout: JSON.stringify({ total_count: rows.length, [field]: rows }),
    stderr: ''
  })
  vi.mocked(ghExecFileAsync)
    .mockRejectedValueOnce(new Error('graphql unavailable'))
    .mockResolvedValueOnce(
      page('check_runs', [
        {
          id: 500,
          name: 'Build',
          status: 'completed',
          conclusion: 'success',
          check_suite: { id: 10 }
        }
      ])
    )
    .mockResolvedValueOnce(page('statuses', []))
    .mockResolvedValueOnce(
      page('check_suites', [
        {
          id: 10,
          status: 'completed',
          conclusion: 'failure',
          latest_check_runs_count: 0,
          app: { name: 'GitHub Actions' }
        },
        {
          id: 11,
          status: 'completed',
          conclusion: 'failure',
          latest_check_runs_count: 0,
          app: { name: 'GitHub Actions' }
        },
        {
          id: 12,
          status: 'completed',
          conclusion: 'failure',
          latest_check_runs_count: null,
          app: { name: 'GitHub Actions' }
        },
        {
          id: 13,
          status: 'completed',
          conclusion: 'failure',
          app: { name: 'GitHub Actions' }
        },
        {
          id: 14,
          status: 'completed',
          conclusion: 'failure',
          latest_check_runs_count: 2,
          app: { name: 'GitHub Actions' }
        },
        {
          id: 15,
          status: 'in_progress',
          conclusion: 'failure',
          latest_check_runs_count: 0,
          app: { name: 'GitHub Actions' }
        },
        {
          id: 16,
          status: 'completed',
          conclusion: 'cancelled',
          latest_check_runs_count: 0,
          app: { name: 'GitHub Actions' }
        },
        {
          id: 17,
          status: 'completed',
          conclusion: 'action_required',
          latest_check_runs_count: 0,
          app: { name: 'GitHub Actions' }
        }
      ])
    )

  const result = await getPRChecksObservation('/repo', 45, headSha, {
    owner: 'acme',
    repo: 'widgets',
    host: 'github.com'
  })
  expect(result.checks).toMatchObject([
    { name: 'Build', status: 'completed', conclusion: 'success', checkRunId: 500 },
    { name: 'GitHub Actions #11', status: 'completed', conclusion: 'failure' },
    { name: 'GitHub Actions #17', status: 'completed', conclusion: 'action_required' }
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

it('GraphQL excludes unknown, nonzero, incomplete, and represented suites while keeping action_required pending', async () => {
  vi.mocked(ghExecFileAsync).mockResolvedValueOnce(
    response(
      {
        oid: headSha,
        statusCheckRollup: {
          contexts: connection(
            [
              {
                __typename: 'CheckRun',
                name: 'Build',
                databaseId: 600,
                status: 'COMPLETED',
                conclusion: 'SUCCESS',
                checkSuite: { databaseId: 20 }
              }
            ],
            null
          )
        },
        checkSuites: connection(
          [
            {
              databaseId: 20,
              status: 'COMPLETED',
              conclusion: 'FAILURE',
              checkRuns: { totalCount: 0 },
              app: { name: 'GitHub Actions' }
            },
            {
              databaseId: 21,
              status: 'COMPLETED',
              conclusion: 'STARTUP_FAILURE',
              checkRuns: { totalCount: 0 },
              app: { name: 'GitHub Actions' }
            },
            {
              databaseId: 22,
              status: 'COMPLETED',
              conclusion: 'FAILURE',
              checkRuns: null,
              app: { name: 'GitHub Actions' }
            },
            {
              databaseId: 23,
              status: 'COMPLETED',
              conclusion: 'FAILURE',
              app: { name: 'GitHub Actions' }
            },
            {
              databaseId: 24,
              status: 'COMPLETED',
              conclusion: 'FAILURE',
              checkRuns: { totalCount: 1 },
              app: { name: 'GitHub Actions' }
            },
            {
              databaseId: 25,
              status: 'IN_PROGRESS',
              conclusion: 'FAILURE',
              checkRuns: { totalCount: 0 },
              app: { name: 'GitHub Actions' }
            },
            {
              databaseId: 26,
              status: 'COMPLETED',
              conclusion: 'CANCELLED',
              checkRuns: { totalCount: 0 },
              app: { name: 'GitHub Actions' }
            },
            {
              databaseId: 27,
              status: 'COMPLETED',
              conclusion: 'ACTION_REQUIRED',
              checkRuns: { totalCount: 0 },
              app: { name: 'GitHub Actions' }
            }
          ],
          null
        )
      },
      46
    )
  )

  const result = await getPRChecksObservation('/repo', 46, headSha, {
    owner: 'acme',
    repo: 'widgets',
    host: 'github.com'
  })
  expect(result.checks).toMatchObject([
    { name: 'Build', status: 'completed', conclusion: 'success', checkRunId: 600 },
    { name: 'GitHub Actions #21', status: 'completed', conclusion: 'failure' },
    { name: 'GitHub Actions #27', status: 'completed', conclusion: 'action_required' }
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
