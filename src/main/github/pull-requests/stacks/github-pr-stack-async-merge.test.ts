// Guards against falsely failing an already-submitted stack merge on transient 5xx JSON poll errors, hammering rate limits, or hiding 4xx REST error reasons.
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

function ghError(stderr: string, stdout = ''): Error {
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

  it('keeps polling through transient 5xx JSON and non-JSON transport poll errors until merged', async () => {
    vi.mocked(ghExecFileAsync)
      .mockResolvedValueOnce(pending)
      .mockRejectedValueOnce(
        ghError('gh: Server Error (HTTP 502)', JSON.stringify({ message: 'Server Error' }))
      )
      .mockRejectedValueOnce(
        ghError(
          'gh: Internal Server Error (HTTP 500)',
          JSON.stringify({ message: 'Server Error', status: '500' })
        )
      )
      .mockRejectedValueOnce(ghError('gh: HTTP 408', '<html>408 Timeout</html>'))
      .mockRejectedValueOnce(ghError('Post https://api.github.com: ETIMEDOUT'))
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

  it.each([
    [
      'HTTP 422 JSON mentioning HTTP 502',
      ghError(
        'gh: Check failed with HTTP 502 (HTTP 422)',
        JSON.stringify({ message: 'Check failed with HTTP 502' })
      ),
      'Check failed with HTTP 502'
    ],
    [
      'permission-denied HTTP 403 JSON',
      ghError(
        'gh: Resource not accessible by integration (HTTP 403)',
        JSON.stringify({ message: 'Resource not accessible by integration', status: '403' })
      ),
      'Resource not accessible by integration'
    ],
    [
      'non-JSON HTML HTTP 403',
      ghError('gh: HTTP 403', '<html>403 Forbidden</html>'),
      'gh: HTTP 403'
    ]
  ])('stops polling immediately and surfaces %s failures', async (_label, error, expected) => {
    vi.mocked(ghExecFileAsync)
      .mockResolvedValueOnce(pending)
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(merged)

    const result = mergeGitHubPRStack(args)
    await vi.runAllTimersAsync()
    await expect(result).resolves.toEqual({ ok: false, error: expected })
  })

  it('surfaces errors[].message on terminal 422 submit responses', async () => {
    vi.mocked(ghExecFileAsync).mockRejectedValueOnce(
      ghError(
        'gh: Validation Failed (HTTP 422)',
        JSON.stringify({
          message: 'Validation Failed',
          errors: [{ message: 'Head branch was modified' }]
        })
      )
    )

    await expect(mergeGitHubPRStack(args)).resolves.toEqual({
      ok: false,
      error: 'Head branch was modified'
    })
  })
})
