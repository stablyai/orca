import { describe, expect, it, vi } from 'vitest'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { trackRunningNotebookKernel } from '../../../notebook/running-notebook-kernels'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import { WorktreeTerminalStops } from '../../terminal/stop/worktree-terminal-stop'
import { ABANDONED_SWEEP_GRACE_MS } from './forced-sweep-settlement'
import { WorkspaceSelectorGitNotFoundError } from '../catalog/missing-git-selector-error'
import {
  killAllProcessesForWorktree,
  WORKTREE_PROCESS_SWEEP_TIMEOUT_MS,
  type WorktreeTeardownDeps,
  type WorktreeTeardownRuntime
} from './worktree-teardown'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test either switches these sweeps off or supplies the calls they make.
const localProvider = {} as IPtyProvider
const destructiveRemoval: WorktreeTeardownDeps = {
  localProvider,
  requirePhysicalStop: true,
  includeProviderInventory: false,
  includeLocalRegistry: false
}

function trackKernel(cwd: string) {
  let exit: () => void = () => {}
  const exited = new Promise<void>((resolve) => {
    exit = resolve
  })
  let stopRequested: () => void = () => {}
  const stopRequest = new Promise<void>((resolve) => {
    stopRequested = resolve
  })
  const shutdown = vi.fn(() => stopRequested())
  trackRunningNotebookKernel({ cwd, python: 'python3', shutdown, exited })
  return { shutdown, exit, stopRequest }
}

describe('killAllProcessesForWorktree notebook kernels', () => {
  it('stops kernels inside the checkout and waits for them to exit before it returns', async () => {
    const kernel = trackKernel('/work/wt1/notebooks')
    const sibling = trackKernel('/work/wt10/notebooks')
    let returned = false

    const teardown = killAllProcessesForWorktree('repo-1::/work/wt1', destructiveRemoval).then(
      () => {
        returned = true
      }
    )
    await kernel.stopRequest
    expect(kernel.shutdown).toHaveBeenCalledTimes(1)
    expect(returned).toBe(false)

    kernel.exit()
    await teardown
    expect(returned).toBe(true)
    expect(sibling.shutdown).not.toHaveBeenCalled()
    sibling.exit()
  })

  it('refuses deletion when a kernel outlives the deadline unless the stop is waived', async () => {
    vi.useFakeTimers()
    try {
      const kernel = trackKernel('/work/wt3/notebooks')
      const removal = { ...destructiveRemoval, timeoutMs: 20 }

      const refused = expect(
        killAllProcessesForWorktree('repo-1::/work/wt3', removal)
      ).rejects.toThrow('repo-1::/work/wt3')
      await vi.advanceTimersByTimeAsync(20)
      await refused

      const forced = killAllProcessesForWorktree('repo-1::/work/wt3', {
        ...removal,
        allowUnverifiedStop: true
      })
      await vi.advanceTimersByTimeAsync(20 + ABANDONED_SWEEP_GRACE_MS)
      await expect(forced).resolves.toBeDefined()
      kernel.exit()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('killAllProcessesForWorktree on a loaded host', () => {
  function removeFromSlowHost(
    worktreePath: string,
    ptyCount: number,
    shutdownReply: Promise<void>,
    beforeStops?: () => Promise<void>
  ) {
    const worktreeId = `repo-1::${worktreePath}`
    const ptyIds = Array.from({ length: ptyCount }, (_, index) => `${worktreeId}@@pty${index}`)
    const live = new Set(ptyIds)
    const listReply = Promise.withResolvers<void>()
    const shutdown = vi.fn(async (id: string) => {
      await shutdownReply
      live.delete(id)
    })
    const terminalStops = new WorktreeTerminalStops(
      {
        getStore: () => null,
        getPtys: () => new Map(),
        getPtyController: () => ptyController,
        boundLeaves: () => ptyIds.map((ptyId) => ({ worktreeId, ptyId }))
      },
      {
        captureReadyGraphEpoch: () => 0,
        assertStableReadyGraph: () => {},
        resolveWorkspaceSelector: () => Promise.reject(new Error('selector_not_found'))
      }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a worktree stop calls only this controller member.
    const ptyController = {
      stopAndWait: async (id) => {
        await shutdown(id)
        return true
      }
    } as RuntimePtyController
    const removal = killAllProcessesForWorktree(worktreeId, {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a teardown without structured sessions calls only this runtime member.
      runtime: {
        parts: { stops: { stopTerminalsForWorktree: (...args) => terminalStops.stop(...args) } }
      } as WorktreeTeardownRuntime,
      resolvedWorktreeId: worktreeId,
      localProvider: {
        ...localProvider,
        listProcesses: async () => {
          await listReply.promise
          return [...live].map((id) => ({ id, cwd: worktreePath, title: 'zsh' }))
        },
        shutdown
      },
      requirePhysicalStop: true,
      includeLocalRegistry: false,
      beforeStops
    })
    return { live, listReply, shutdown, removal }
  }

  it.each([8_000, 12_000])(
    'removes a workspace whose terminals were listed after %i ms',
    async (listReplyMs) => {
      vi.useFakeTimers()
      try {
        const shutdownReply = Promise.withResolvers<void>()
        const { live, listReply, removal } = removeFromSlowHost(
          '/work/wt4',
          4,
          shutdownReply.promise
        )
        const settled = expect(removal).resolves.toBeDefined()
        await vi.advanceTimersByTimeAsync(listReplyMs)
        listReply.resolve()
        await vi.advanceTimersByTimeAsync(3_000)
        shutdownReply.resolve()
        await settled
        expect(live.size).toBe(0)
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it('vetoes a removal after its slow list and before any stop', async () => {
    vi.useFakeTimers()
    try {
      const veto = new Error('terminal resumed')
      const beforeStops = vi.fn(async () => {
        throw veto
      })
      const { listReply, shutdown, removal } = removeFromSlowHost(
        '/work/wt5',
        1,
        Promise.resolve(),
        beforeStops
      )
      const refused = expect(removal).rejects.toBe(veto)
      await vi.advanceTimersByTimeAsync(12_000)
      expect(beforeStops).not.toHaveBeenCalled()
      listReply.resolve()
      await refused
      await vi.runAllTimersAsync()
      expect(beforeStops).toHaveBeenCalledTimes(1)
      expect(shutdown).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses deletion while a listed terminal was reached too late to be stopped', async () => {
    vi.useFakeTimers()
    try {
      // More terminals than stop at once, so the last one waits for the slow ones before it.
      const shutdownReply = Promise.withResolvers<void>()
      const { live, listReply, removal } = removeFromSlowHost(
        '/work/wt6',
        33,
        shutdownReply.promise
      )
      const settled = expect(removal).rejects.toThrow('still live: repo-1::/work/wt6@@pty32')
      listReply.resolve()
      await vi.advanceTimersByTimeAsync(0)
      // A blocked event loop passes the deadline before its timer runs.
      vi.setSystemTime(Date.now() + WORKTREE_PROCESS_SWEEP_TIMEOUT_MS)
      shutdownReply.resolve()
      await settled
      expect([...live]).toEqual(['repo-1::/work/wt6@@pty32'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('treats missing-Git selector diagnostics from runtime PTY sweeps as zero runtime PTYs', async () => {
    const stopTerminalsForWorktree = vi.fn().mockRejectedValue(
      new WorkspaceSelectorGitNotFoundError({
        id: 'repo-1',
        path: '/work/wt4',
        displayName: 'DemoApp'
      })
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test exercises only stopTerminalsForWorktree.
    const runtime = { stopTerminalsForWorktree } as unknown as WorktreeTeardownRuntime

    await expect(
      killAllProcessesForWorktree('repo-1::/work/wt4', {
        ...destructiveRemoval,
        runtime
      })
    ).resolves.toMatchObject({ runtimeStopped: 0 })
    expect(stopTerminalsForWorktree).toHaveBeenCalledTimes(1)
  })
})
