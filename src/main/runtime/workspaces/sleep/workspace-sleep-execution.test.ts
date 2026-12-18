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
    suspendVm: vi.fn(async () => true),
    ownRecords: vi.fn(() => []),
    watchReopen: vi.fn(() => () => false),
    ...overrides
  }
}

function batch() {
  return {
    chatsSettled: vi.fn(),
    batchCanSuspend: Promise.resolve(true)
  }
}

describe('sleepWorkspace hostGone', () => {
  it('keeps the workspace open and skips suspend when the terminal host is unreachable', async () => {
    const suspendVm = vi.fn(async () => true)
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
    const suspendVm = vi.fn(async () => true)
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

  it('treats paired-host runtime_timeout as lost contact so hostGone can proceed', async () => {
    const suspendVm = vi.fn(async () => true)
    const result = await sleepWorkspace(
      deps({
        callEnvironment: () => async () => {
          throw Object.assign(new Error('Pairing timed out.'), { code: 'runtime_timeout' })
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
    expect(result.failure).toBeUndefined()
    expect(result.unverifiable).toBe(true)
    expect(suspendVm).toHaveBeenCalledTimes(1)
  })

  it('treats dial failures marked lostContact as unverifiable for hostGone', async () => {
    const suspendVm = vi.fn(async () => true)
    const result = await sleepWorkspace(
      deps({
        callEnvironment: () => async () => {
          throw Object.assign(new Error('Could not connect to the remote Orca runtime.'), {
            code: 'remote_runtime_unavailable',
            data: { lostContact: true }
          })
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
    expect(result.failure).toBeUndefined()
    expect(result.unverifiable).toBe(true)
    expect(suspendVm).toHaveBeenCalledTimes(1)
  })

  it('keeps answered remote_runtime_unavailable refusals fail-closed', async () => {
    const suspendVm = vi.fn(async () => true)
    const result = await sleepWorkspace(
      deps({
        callEnvironment: () => async () => {
          throw Object.assign(new Error('Relay refused.'), {
            code: 'remote_runtime_unavailable'
          })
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
    expect(result.failure).toBe('Relay refused.')
    expect(result.unverifiable).toBe(false)
    expect(suspendVm).not.toHaveBeenCalled()
  })

  it('with hostGone, still refuses when the host proves terminals are still live', async () => {
    const suspendVm = vi.fn(async () => true)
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

  it('with hostGone, refuses legacy peers that kept reporting live terminals', async () => {
    const suspendVm = vi.fn(async () => true)
    const result = await sleepWorkspace(
      deps({
        callEnvironment: () => async () => {
          throw new Error('terminal_worktree_sleep_legacy_still_live')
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
    expect(result.failure).toBe('terminal_worktree_sleep_legacy_still_live')
    expect(result.unverifiable).toBe(false)
    expect(suspendVm).not.toHaveBeenCalled()
  })

  it('with hostGone, treats unanswered legacy verification as lost contact', async () => {
    const suspendVm = vi.fn(async () => true)
    const result = await sleepWorkspace(
      deps({
        callEnvironment: () => async () => {
          throw new Error('terminal_worktree_sleep_legacy_unverified')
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
    expect(result.failure).toBeUndefined()
    expect(result.unverifiable).toBe(true)
    expect(suspendVm).toHaveBeenCalledTimes(1)
  })

  it('keeps the VM up when legacy verification answers with unusable evidence before losing contact', async () => {
    vi.useFakeTimers()
    try {
      const suspendVm = vi.fn(async () => true)
      let listed = false
      const sleeping = sleepWorkspace(
        deps({
          suspendVm,
          callEnvironment: () => async (method) => {
            if (method === 'terminal.sleep') {
              throw Object.assign(new Error('Unknown method'), { code: 'method_not_found' })
            }
            if (method === 'terminal.stop') {
              return {}
            }
            if (!listed) {
              listed = true
              return { terminals: [], totalCount: 1, truncated: true }
            }
            throw Object.assign(new Error('Timed out'), { code: 'runtime_timeout' })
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
      await vi.runAllTimersAsync()
      expect(await sleeping).toMatchObject({
        failure: 'terminal_list_invalid_response',
        unverifiable: false
      })
      expect(suspendVm).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('with hostGone, keeps the workspace open when suspension is skipped', async () => {
    const suspendVm = vi.fn(async () => false)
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
    expect(result.failure).toBe('connection timed out')
    expect(result.unverifiable).toBe(true)
    expect(suspendVm).toHaveBeenCalledTimes(1)
    expect(notices).toEqual([{ phase: 'ended', slept: false }])
  })

  it('with hostGone, keeps the workspace open when there is no suspend path', async () => {
    const result = await sleepWorkspace(
      deps({
        callEnvironment: () => async () => {
          throw new Error('connection timed out')
        },
        suspendVm: null
      }),
      target(),
      true,
      batch(),
      () => false,
      undefined,
      undefined,
      true
    )
    expect(result.failure).toBe('connection timed out')
    expect(result.unverifiable).toBe(true)
  })
})
