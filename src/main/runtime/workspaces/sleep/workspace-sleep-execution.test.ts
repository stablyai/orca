import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceSleepDeps } from './workspace-sleep-execution'
import { sleepWorkspace } from './workspace-sleep-execution'
import type { WorkspaceSleepTarget } from '../../../../shared/workspace/lifecycle/workspace-sleep'

const target = (worktreeId = 'wt-1'): WorkspaceSleepTarget => ({
  worktreeId,
  terminalHost: { kind: 'environment', environmentId: 'env-1' },
  chatHosts: []
})

function deps(overrides: Partial<WorkspaceSleepDeps> = {}): WorkspaceSleepDeps {
  return {
    notify: vi.fn(),
    sleepOwnTerminals: vi.fn(),
    callEnvironment: vi.fn(),
    stopOwnChats: vi.fn(),
    vmWakeSettled: vi.fn(async () => {}),
    suspendVm: vi.fn(async () => {}),
    ownRecords: vi.fn(() => []),
    watchReopen: vi.fn(() => () => false),
    ...overrides
  }
}

function batch() {
  return {
    chatsSettled: vi.fn(),
    batchChatsSettled: Promise.resolve()
  }
}

describe('sleepWorkspace hostGone', () => {
  it('keeps the workspace open and skips suspend when the terminal host is unreachable', async () => {
    const suspendVm = vi.fn(async () => {})
    const notices: { phase: string; slept?: boolean }[] = []
    const result = await sleepWorkspace(
      deps({
        callEnvironment: () => async () => {
          throw new Error('connection timed out')
        },
        suspendVm,
        notify: (notice) => {
          if (notice.phase === 'ended') {
            notices.push({ phase: notice.phase, slept: notice.slept })
          }
        }
      }),
      target(),
      true,
      batch(),
      () => false
    )
    expect(result.failure).toBe('connection timed out')
    expect(result.unverifiable).toBe(true)
    expect(suspendVm).not.toHaveBeenCalled()
    expect(notices).toEqual([{ phase: 'ended', slept: false }])
  })

  it('with hostGone, suspends the VM and settles asleep after an unverifiable terminal stop', async () => {
    const suspendVm = vi.fn(async () => {})
    const notices: { phase: string; slept?: boolean }[] = []
    const result = await sleepWorkspace(
      deps({
        callEnvironment: () => async () => {
          throw new Error('connection timed out')
        },
        suspendVm,
        notify: (notice) => {
          if (notice.phase === 'ended') {
            notices.push({ phase: notice.phase, slept: notice.slept })
          }
        }
      }),
      target(),
      true,
      batch(),
      () => false,
      undefined,
      undefined,
      true
    )
    expect(result.failure).toBeUndefined()
    expect(result.unverifiable).toBe(true)
    expect(suspendVm).toHaveBeenCalledTimes(1)
    expect(notices).toEqual([{ phase: 'ended', slept: true }])
  })

  it('with hostGone, still refuses when the host proves terminals are still live', async () => {
    const suspendVm = vi.fn(async () => {})
    const result = await sleepWorkspace(
      deps({
        callEnvironment: () => async () => {
          throw new Error('terminal_worktree_sleep_still_live')
        },
        suspendVm
      }),
      target(),
      true,
      batch(),
      () => false,
      undefined,
      undefined,
      true
    )
    expect(result.failure).toBe('terminal_worktree_sleep_still_live')
    expect(result.unverifiable).toBe(false)
    expect(suspendVm).not.toHaveBeenCalled()
  })
})
