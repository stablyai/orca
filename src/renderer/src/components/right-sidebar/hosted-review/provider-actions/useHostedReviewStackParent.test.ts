// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useHostedReviewStackParent } from './useHostedReviewStackParent'

describe('useHostedReviewStackParent', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('pins the parent lookup to the repository execution host', async () => {
    const fetchHostedReviewForBranch = vi.fn().mockResolvedValue({
      provider: 'github',
      state: 'open',
      number: 41,
      url: 'https://github.com/acme/repo/pull/41'
    })

    renderHook(() =>
      useHostedReviewStackParent({
        enabled: true,
        repoPath: '/workspace/repo',
        repoId: 'repo-1',
        repoOwnerExecutionHostId: 'ssh:host-a',
        base: 'feature/base',
        repoDefaultBase: 'main',
        head: 'feature/head',
        fetchHostedReviewForBranch
      })
    )

    await act(async () => {
      vi.advanceTimersByTime(300)
      await Promise.resolve()
    })

    expect(fetchHostedReviewForBranch).toHaveBeenCalledTimes(1)
    expect(fetchHostedReviewForBranch).toHaveBeenCalledWith('/workspace/repo', 'feature/base', {
      repoId: 'repo-1',
      repoOwnerExecutionHostId: 'ssh:host-a',
      active: true
    })
  })
})
