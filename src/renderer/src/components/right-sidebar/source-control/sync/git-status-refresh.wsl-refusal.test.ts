// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const getRuntimeGitStatus = vi.fn()
vi.mock('@/runtime/source-control/git/runtime-git-status-client', () => ({
  getRuntimeGitStatus: (...args: unknown[]) => getRuntimeGitStatus(...args)
}))

import { refreshGitStatusForWorktree } from './git-status-refresh'
import { useRefreshOnHostContact } from './use-refresh-on-host-contact'
import { resetWslStatusRefusalsForTests } from './wsl-status-refusals'

const listeners = new Set<(distro: unknown) => void>()
const PATH = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\proj'

beforeEach(() => {
  vi.stubGlobal('api', {
    preflight: {
      onWslDistroRunning: (listener: (distro: unknown) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  listeners.clear()
  resetWslStatusRefusalsForTests()
  getRuntimeGitStatus.mockReset()
})

it("a refused status refresh recovers on its distro's running signal, end to end", async () => {
  const refreshNow = vi.fn()
  renderHook(() =>
    useRefreshOnHostContact('local', { current: { refreshNow } }, { current: true }, 'wt', PATH)
  )
  getRuntimeGitStatus.mockRejectedValue(
    new Error(
      "WSL distro 'orca-qa-f4' is not running. Retry, or open a terminal in it, to start it."
    )
  )

  await expect(
    refreshGitStatusForWorktree({
      target: { kind: 'local' },
      ownerHostId: null,
      worktreeId: 'wt',
      worktreePath: PATH,
      deps: {
        setGitStatus: vi.fn(),
        updateWorktreeGitIdentity: vi.fn(),
        setUpstreamStatus: vi.fn(),
        fetchUpstreamStatus: vi.fn()
      }
    })
  ).rejects.toThrow('is not running')

  listeners.forEach((listener) => listener('orca-qa-f4'))
  expect(refreshNow).toHaveBeenCalledTimes(1)
})
