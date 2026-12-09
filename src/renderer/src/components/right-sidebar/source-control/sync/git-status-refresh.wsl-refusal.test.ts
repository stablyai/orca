// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const getRuntimeGitStatus = vi.fn()
vi.mock('@/runtime/source-control/git/runtime-git-status-client', () => ({
  getRuntimeGitStatus: (...args: unknown[]) => getRuntimeGitStatus(...args)
}))

import { refreshGitStatusForWorktree } from './git-status-refresh'
import { useWslStatusRecovery } from './use-refresh-on-host-contact'
import {
  resetWslStatusRefusalsForTests,
  trackedWslStatusRefusalCountForTests
} from './wsl-status-refusals'
import { wslDistroStoppedMessage } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const listeners = new Set<(distro: string) => void>()
const PATH = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\proj'

beforeEach(() => {
  vi.stubGlobal('api', {
    preflight: {
      onWslDistroRunning: (listener: (distro: string) => void) => {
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

function refresh(target: RuntimeClientTarget) {
  return refreshGitStatusForWorktree({
    target,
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
}

function observe() {
  const refreshNow = vi.fn()
  renderHook(() => useWslStatusRecovery('wt', { current: { refreshNow } }, { current: true }))
  getRuntimeGitStatus.mockRejectedValue(new Error(wslDistroStoppedMessage('orca-qa-f4')))
  return refreshNow
}

it("a refused status refresh recovers on its distro's running signal, end to end", async () => {
  const refreshNow = observe()
  await expect(refresh({ kind: 'local' })).rejects.toThrow('is not running')

  listeners.forEach((listener) => listener('orca-qa-f4'))
  expect(refreshNow).toHaveBeenCalledTimes(1)
})

it("records no refusal from a remote runtime's read, which main's signal never speaks for", async () => {
  const refreshNow = observe()
  await expect(refresh({ kind: 'environment', environmentId: 'env-1' })).rejects.toThrow()

  expect(trackedWslStatusRefusalCountForTests()).toBe(0)
  listeners.forEach((listener) => listener('orca-qa-f4'))
  expect(refreshNow).not.toHaveBeenCalled()
})
