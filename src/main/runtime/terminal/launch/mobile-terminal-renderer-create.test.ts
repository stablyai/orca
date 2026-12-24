import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  REPO,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'

afterEach(() => {
  vi.useRealTimers()
})

describe('createMobileSessionTerminal qoder-cn retry reconciliation', () => {
  it('assigns deterministic identity and reconciles a retried qoder-cn create instead of spawning a duplicate PTY', async () => {
    vi.useFakeTimers()
    const { runtime } = await setupMainOwnedWorkspace()
    const processes: {
      id: string
      pid: number
      title: string
      worktreeId: string
      terminalHandle?: string
    }[] = []
    let nextId = 0
    const spawn = vi.fn(async (opts: { preAllocatedHandle?: string }) => {
      nextId += 1
      const id = `pty-qoder-cn-${nextId}`
      processes.push({
        id,
        pid: 4240 + nextId,
        title: 'Qoder CLI CN',
        worktreeId: WORKTREE_ID,
        ...(opts.preAllocatedHandle ? { terminalHandle: opts.preAllocatedHandle } : {})
      })
      return { id }
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawn, listProcesses, write, kill and getForegroundProcess are the controller calls exercised by create and retry reconciliation.
    runtime.setPtyController({
      spawn,
      listProcesses: async () => processes,
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    } as never)

    vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })

    const request = {
      person: 'owner' as const,
      clientNavigationId: 'mobile-1',
      clientMutationId: 'mut-qoder-cn',
      command: 'qodercli --resume s-1',
      launchAgent: 'qoder-cn' as const
    }

    const first = await runtime.createMobileSessionTerminal(WORKTREE_ID, request)
    expect(first.tab.parentTabId).toBe('06c8b64d-6b96-4761-861e-9cd78bf6a81d')
    expect(first.tab.leafId).toBe('13609a65-6807-4a04-853b-470e7300a686')
    expect(spawn).toHaveBeenCalledTimes(1)

    // Advance past the 60s in-memory mutation result TTL so the retry exercises PTY reconciliation.
    await vi.advanceTimersByTimeAsync(61_000)

    const retried = await runtime.createMobileSessionTerminal(WORKTREE_ID, request)
    expect(retried.tab.parentTabId).toBe('06c8b64d-6b96-4761-861e-9cd78bf6a81d')
    expect(retried.tab.leafId).toBe('13609a65-6807-4a04-853b-470e7300a686')
    expect(retried.tab.terminal).toBe(first.tab.terminal)
    expect(spawn).toHaveBeenCalledTimes(1)
  })
})
