import { mkdir, writeFile, unlink } from 'node:fs/promises'
import { getDaemonRuntimeDirPath } from '../../../daemon/launch/daemon-launch-paths'
import { getDaemonPidPath } from '../../../daemon/launch/daemon-spawner'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { disposePtyIpc, installPtyIpc } from '../../../ipc/pty/register-handlers'
import { OrcaRuntimeService } from '../../orca-runtime'
import { startFirstWindowStartupServices } from '../../../startup/pty-startup/first-window-startup-services'
import { describe, expect, it, vi } from 'vitest'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { trackRunningNotebookKernel } from '../../../notebook/running-notebook-kernels'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import { WorktreeTerminalStops } from '../../terminal/stop/worktree-terminal-stop'
import { ABANDONED_SWEEP_GRACE_MS } from './forced-sweep-settlement'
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
    const ptyHost: WorktreeTeardownRuntime['parts']['ptyHost'] = {
      getPtyLivenessVerdict: () => null
    }
    const removal = killAllProcessesForWorktree(worktreeId, {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a teardown without structured sessions reads only these runtime parts.
      runtime: {
        parts: {
          ptyHost,
          stops: { stopTerminalsForWorktree: (...args) => terminalStops.stop(...args) }
        }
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
})

it('refuses deletion after a failed handoff until the unseen owner is gone or explicitly waived', async () => {
  const runtime = new OrcaRuntimeService(null, undefined, { getLocalProvider: getLocalPtyProvider })
  const dir = getDaemonRuntimeDirPath()
  await mkdir(dir, { recursive: true })
  const record = getDaemonPidPath(dir)
  const startup = startFirstWindowStartupServices({
    startDaemonPtyProvider: async () => {
      await writeFile(record, String(process.pid))
      throw new Error('unreachable')
    },
    startAgentHookServer: async () => {},
    onDaemonError: () => {},
    onAgentHookServerError: () => {}
  })
  try {
    installPtyIpc({
      runtime,
      options: { awaitLocalPtyProviderStartup: () => startup.localPtyProviderReady }
    })
    const removal = runtime.parts.stops.removalPtys
    await expect(removal.stop('repo::/checkout')).rejects.toThrow('Force delete')
    await removal.stop('repo::/checkout', { allowUnverifiedStop: true })
    await unlink(record)
    await removal.stop('repo::/checkout')
  } finally {
    disposePtyIpc()
  }
})

it('stops a surviving shell on the provider installed during deletion', async () => {
  const previous = getLocalPtyProvider()
  const runtime = new OrcaRuntimeService(null, undefined, { getLocalProvider: getLocalPtyProvider })
  const gate = Promise.withResolvers<void>()
  const restored = new LocalPtyProvider()
  let live = true
  restored.listProcesses = async () =>
    live ? [{ id: 'repo::/checkout@@survivor', cwd: '/checkout', title: 'agent' }] : []
  restored.shutdown = async () => {
    live = false
  }
  try {
    installPtyIpc({ runtime, options: { awaitLocalPtyProviderStartup: () => gate.promise } })
    const removal = runtime.parts.stops.removalPtys.stop('repo::/checkout')
    setLocalPtyProvider(restored)
    gate.resolve()
    await removal
    expect(live).toBe(false)
  } finally {
    disposePtyIpc()
    setLocalPtyProvider(previous)
  }
})
