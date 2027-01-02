// Guards against reporting a submitted stack merge as failed on a 5xx poll, and against polling on through a rate limit.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { mergeGitHubPRStack } from './github-pr-stack-async-merge'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ghExecFileAsync: vi.fn()
}))

const args: Parameters<typeof mergeGitHubPRStack>[0] = {
  repository: { owner: 'acme', repo: 'widgets', host: 'github.com' },
  prNumber: 42,
  method: 'squash',
  mergeAction: 'direct_merge',
  ghOptions: {}
}

const pending = {
  stdout: JSON.stringify({ status: 'pending', details: { uuid: 'merge-1' } }),
  stderr: ''
}
const merged = { stdout: JSON.stringify({ status: 'merged' }), stderr: '' }
const pendingOutcome = {
  ok: false,
  error: 'GitHub is still merging this stack. Refresh to check its status.',
  errorCode: 'github.stackMergePending'
}

function ghError(stderr: string, stdout: string): Error {
  return Object.assign(new Error(stderr), { stdout, stderr })
}

describe('mergeGitHubPRStack', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps polling through 408/5xx JSON poll errors until merged', async () => {
    vi.mocked(ghExecFileAsync)
      .mockResolvedValueOnce(pending)
      .mockRejectedValueOnce(
        ghError('gh: Server Error (HTTP 502)', JSON.stringify({ message: 'Server Error' }))
      )
      .mockRejectedValueOnce(
        ghError('gh: Request Timeout (HTTP 408)', JSON.stringify({ message: 'Request Timeout' }))
      )
      .mockResolvedValueOnce(merged)

    const result = mergeGitHubPRStack(args)
    await vi.runAllTimersAsync()
    await expect(result).resolves.toEqual({ ok: true })
  })

  it.each([
    [
      'HTTP 429 JSON',
      ghError(
        'gh: Too Many Requests (HTTP 429)',
        JSON.stringify({ message: 'Too Many Requests', status: '429' })
      )
    ],
    [
      'rate-limited HTTP 403 JSON',
      ghError(
        'gh: API rate limit exceeded (HTTP 403)',
        JSON.stringify({ message: 'API rate limit exceeded', status: '403' })
      )
    ]
  ])('stops polling immediately as pending on %s without retrying', async (_label, error) => {
    vi.mocked(ghExecFileAsync)
      .mockResolvedValueOnce(pending)
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(merged)

    const result = mergeGitHubPRStack(args)
    await vi.runAllTimersAsync()
    await expect(result).resolves.toEqual(pendingOutcome)
  })
})
