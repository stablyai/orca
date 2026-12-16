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
