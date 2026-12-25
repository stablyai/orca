import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { getPRCheckDetails } from './get-pr-check-details'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))
vi.mock('../../repositories/github-api-repository', () => ({
  resolveGitHubRepoExecution: async () => ({ ownerRepo: { owner: 'o', repo: 'r' }, ghOptions: {} })
}))
vi.mock('./check-job-log-tails', () => ({ attachFailedJobLogTails: vi.fn() }))

it('maps the job a refused check-run read already fetched without listing the run jobs', async () => {
  const openedJob = { id: 120, name: 'test', status: 'completed', conclusion: 'failure' }
  vi.mocked(ghExecFileAsync)
    .mockRejectedValueOnce(new Error('HTTP 403: Resource not accessible by personal access token'))
    .mockResolvedValueOnce({ stdout: JSON.stringify(openedJob), stderr: '' })

  const details = await getPRCheckDetails('/repo', { checkRunId: 120, workflowRunId: 9 })

  expect(details?.jobs.map((job) => job.id)).toEqual([120])
  expect(vi.mocked(ghExecFileAsync).mock.calls.map(([argv]) => argv)).toEqual([
    ['api', 'repos/o/r/check-runs/120'],
    ['api', 'repos/o/r/actions/jobs/120']
  ])
})

const jobUrl = 'https://github.com/o/r/actions/runs/9/job/120'

function mockRerun(openedJobRunId: number): void {
  const check = {
    id: 120,
    name: 'test',
    status: 'completed',
    conclusion: 'failure',
    details_url: jobUrl,
    output: { annotations_count: 0 }
  }
  vi.mocked(ghExecFileAsync).mockImplementation(async ([, path]) => {
    const json = (data: unknown) => ({ stdout: JSON.stringify(data), stderr: '' })
    if (path === 'repos/o/r/check-runs/120') {
      return json(check)
    }
    if (path === 'repos/o/r/actions/runs/9/jobs?per_page=100') {
      return json({
        total_count: 1,
        jobs: [{ id: 121, name: 'test', status: 'completed', conclusion: 'success' }]
      })
    }
    if (path === 'repos/o/r/actions/jobs/120') {
      return json({
        id: 120,
        run_id: openedJobRunId,
        name: 'test',
        status: 'completed',
        conclusion: 'failure',
        steps: [{ name: 'Compile', conclusion: 'failure' }]
      })
    }
    throw new Error('HTTP 404: Not Found')
  })
}

it('keeps the opened check and its steps together after a same-name rerun', async () => {
  mockRerun(9)
  const details = await getPRCheckDetails('/repo', {
    checkRunId: 120,
    workflowRunId: 9,
    checkName: 'test'
  })

  expect(details).toMatchObject({
    conclusion: 'failure',
    jobs: [{ id: 120, steps: [{ name: 'Compile', conclusion: 'failure' }] }]
  })
})

it('omits steps from another run when the check only supplies a job link', async () => {
  mockRerun(10)
  const details = await getPRCheckDetails('/repo', {
    workflowRunId: 9,
    checkName: 'test',
    url: jobUrl
  })

  expect(details?.jobs).toEqual([])
})
