import { describe, expect, it, vi } from 'vitest'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { trackRunningNotebookKernel } from '../../../notebook/running-notebook-kernels'
import { ABANDONED_SWEEP_GRACE_MS } from './forced-sweep-settlement'
import {
  killAllProcessesForWorktree,
  WORKTREE_PROCESS_SWEEP_TIMEOUT_MS,
  type WorktreeTeardownDeps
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
  const worktreeId = 'repo-1::/work/wt4'
  const listReplyMs = WORKTREE_PROCESS_SWEEP_TIMEOUT_MS + 2_000

  function removeFromSlowHost(ptyIds: string[], shutdownReply: Promise<void>) {
    const live = new Set(ptyIds)
    const listReply = Promise.withResolvers<void>()
    const removal = killAllProcessesForWorktree(worktreeId, {
      localProvider: {
        ...localProvider,
        listProcesses: async () => {
          await listReply.promise
          return [...live].map((id) => ({ id, cwd: '/work/wt4', title: 'zsh' }))
        },
        shutdown: async (id) => {
          await shutdownReply
          live.delete(id)
        }
      },
      requirePhysicalStop: true,
      includeLocalRegistry: false
    })
    return { live, listReply, removal }
  }

  it('stops a terminal listed after the sweep budget instead of refusing the removal', async () => {
    vi.useFakeTimers()
    try {
      const { live, listReply, removal } = removeFromSlowHost(
        [`${worktreeId}@@late`],
        Promise.resolve()
      )
      const settled = expect(removal).resolves.toMatchObject({ providerStopped: 1 })
      await vi.advanceTimersByTimeAsync(listReplyMs)
      listReply.resolve()
      await settled
      expect(live.size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses deletion while a listed terminal was reached too late to be stopped', async () => {
    vi.useFakeTimers()
    try {
      // More terminals than stop at once, so the last one waits for the slow ones before it.
      const ptyIds = Array.from({ length: 33 }, (_, index) => `${worktreeId}@@pty${index}`)
      const shutdownReply = Promise.withResolvers<void>()
      const { live, listReply, removal } = removeFromSlowHost(ptyIds, shutdownReply.promise)
      const settled = expect(removal).rejects.toThrow(`still live: ${worktreeId}@@pty32`)
      await vi.advanceTimersByTimeAsync(listReplyMs)
      listReply.resolve()
      await vi.advanceTimersByTimeAsync(WORKTREE_PROCESS_SWEEP_TIMEOUT_MS)
      shutdownReply.resolve()
      await settled
      expect([...live]).toEqual([`${worktreeId}@@pty32`])
    } finally {
      vi.useRealTimers()
    }
  })
})
