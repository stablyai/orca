import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { rerunPRChecks } from './rerun-pr-checks'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ghExecFileAsync: vi.fn()
}))
vi.mock('../../repositories/github-api-repository', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolveGitHubRepoExecution: async () => ({
    ownerRepo: { owner: 'acme', repo: 'widgets', host: 'github.com' },
    ghOptions: {}
  })
}))
vi.mock('./get-pr-checks', () => ({
  getPRChecks: async () =>
    [
      [101, 'failure'],
      [102, 'error'],
      [103, 'startup_failure'],
      [104, 'stale']
    ].map(([workflowRunId, conclusion]) => ({
      workflowRunId,
      conclusion,
      url: null
    }))
}))

async function rerunWithRefusals(refusals: Record<number, string>) {
  const asked: number[] = []
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    const runId = Number(/runs\/(\d+)\/rerun-failed-jobs$/.exec(args[3])?.[1])
    asked.push(runId)
    if (refusals[runId]) {
      throw Object.assign(new Error('gh failed'), { stderr: `gh: ${refusals[runId]}\n` })
    }
    return { stdout: '', stderr: '' }
  })
  return { result: await rerunPRChecks('/repo', 7, { failedOnly: true }), asked }
}

it('asks for every classified failed run after GitHub refuses one, but stops when every run would fail', async () => {
  const running = 'This workflow is already running (HTTP 403)'
  expect(await rerunWithRefusals({ 101: running })).toEqual({
    asked: [101, 102, 103, 104],
    result: {
      ok: false,
      error: 'Could not rerun checks — This workflow is already running (3 reruns already started)'
    }
  })
  expect(
    await rerunWithRefusals({ 101: running, 102: running, 103: running, 104: running })
  ).toMatchObject({
    asked: [101, 102, 103, 104],
    result: { ok: false, error: 'Could not rerun checks — This workflow is already running' }
  })
  expect(
    await rerunWithRefusals({ 101: 'Must have admin rights to Repository. (HTTP 403)' })
  ).toMatchObject({ asked: [101], result: { errorCode: 'github.rerunPermissionDenied' } })
  expect(
    await rerunWithRefusals({ 102: 'API rate limit exceeded for user ID 1. (HTTP 403)' })
  ).toMatchObject({ asked: [101, 102], result: { ok: false } })
  expect(await rerunWithRefusals({ 101: 'Not Found (HTTP 404)' })).toMatchObject({
    asked: [101, 102, 103, 104],
    result: { ok: false }
  })
  for (const outage of ['Bad credentials (HTTP 401)', 'Service Unavailable (HTTP 503)']) {
    expect(await rerunWithRefusals({ 101: outage })).toMatchObject({
      asked: [101],
      result: { ok: false }
    })
  }
})
