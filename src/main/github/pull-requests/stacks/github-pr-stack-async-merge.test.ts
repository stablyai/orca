import { beforeEach, describe, expect, it, vi } from 'vitest'

const { ghExecFileAsyncMock } = vi.hoisted(() => ({
  ghExecFileAsyncMock: vi.fn()
}))

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: ghExecFileAsyncMock
}))

vi.mock('../../execution/github-operation-slots', () => ({
  acquire: vi.fn(async () => {}),
  release: vi.fn()
}))

import { mergeGitHubPRStack } from './github-pr-stack-async-merge'

describe('mergeGitHubPRStack', () => {
  beforeEach(() => {
    ghExecFileAsyncMock.mockReset()
  })

  it('reports queued: true when GitHub enqueues a stacked PR and omits queued when merged directly', async () => {
    const baseArgs = {
      repository: { owner: 'acme', repo: 'app', host: 'github.com' },
      prNumber: 7,
      method: 'squash' as const,
      ghOptions: { cwd: '/work/app' }
    }

    ghExecFileAsyncMock.mockResolvedValueOnce({ stdout: JSON.stringify({ status: 'enqueued' }) })
    await expect(mergeGitHubPRStack({ ...baseArgs, mergeAction: 'merge_queue' })).resolves.toEqual({
      ok: true,
      queued: true
    })

    ghExecFileAsyncMock.mockResolvedValueOnce({ stdout: JSON.stringify({ status: 'merged' }) })
    await expect(mergeGitHubPRStack({ ...baseArgs, mergeAction: 'direct_merge' })).resolves.toEqual(
      { ok: true }
    )

    // Pending async merge that settles as enqueued after polling must also propagate queued: true.
    vi.useFakeTimers()
    try {
      ghExecFileAsyncMock
        .mockResolvedValueOnce({
          stdout: JSON.stringify({ status: 'pending', details: { uuid: 'u-1' } })
        })
        .mockResolvedValueOnce({ stdout: JSON.stringify({ status: 'enqueued' }) })
      const polled = mergeGitHubPRStack({ ...baseArgs, mergeAction: 'merge_queue' })
      await vi.advanceTimersByTimeAsync(1_000)
      await expect(polled).resolves.toEqual({ ok: true, queued: true })
    } finally {
      vi.useRealTimers()
    }
  })
})
