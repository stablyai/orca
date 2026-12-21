import { spawn as spawnChild } from 'node:child_process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { WSL_COMMAND_LOOP_ARGV0 } from '../execution/wsl-command-loop'
import { createWslOrcadHostTransport } from './wsl-orcad-host-transport'
import { fenceTransportOnStop, openWslConnectStopFence } from './wsl-orcad-connect-stop-fence'
import { WslDistroNotRunningError } from './wsl-orcad-connection-errors'
import type { WslDistroGateNote } from '../discovery/wsl-background-distro-gate'
import { _resetWslBackgroundStopFencesForTests } from './wsl-orcad-background-stop-fences'

// A stop note's proof: the list read past it no longer names the distro (a terminate).
vi.mock('./wsl-orcad-background-death-check', () => ({
  confirmWslDistroRunsPastDeath: async () => 'stopped'
}))

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

/**
 * A cold-booting distro: every loop wsl.exe outlasts its self-test, and other wsl.exe children run
 * their guest argv with the local sh. `onLoopSpawn` runs as a loop's wsl.exe starts.
 */
function coldBootTransport(proven: boolean, onLoopSpawn: (attempt: number) => void = () => {}) {
  let clock = 0
  let note: (n: WslDistroGateNote) => void = () => {}
  const fence = openWslConnectStopFence('Ubuntu', (listener) => {
    note = listener
    return () => {}
  })
  const spawned: ('loop' | 'direct')[] = []
  const spawn: PipedProcessSpawner = (spec) => {
    const args = [...(spec.args ?? [])]
    if (args.includes(WSL_COMMAND_LOOP_ARGV0)) {
      spawned.push('loop')
      onLoopSpawn(spawned.filter((kind) => kind === 'loop').length)
      return spawnChild(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'pipe' })
    }
    spawned.push('direct')
    const guest = args.slice(args.indexOf('--exec') + 1)
    return spawnChild(guest[0], guest.slice(1), { stdio: 'pipe' })
  }
  const base = createWslOrcadHostTransport({
    target: { kind: 'wsl', id: 'wsl:Ubuntu', distro: 'Ubuntu', label: 'Ubuntu' },
    spawn,
    user: null,
    commandLoopTiming: { readyTimeoutMs: 1_000, retryBackoffMs: [1_000], now: () => clock }
  })
  return {
    transport: fenceTransportOnStop(base, fence),
    base,
    fence,
    spawned,
    // Proven: a running list omitted the distro. Unproven: a holder, link or loop ended.
    stop: () => note({ kind: 'stopped', distro: 'Ubuntu', ...(proven ? { seen: true } : {}) }),
    setClock: (ms: number) => (clock = ms),
    dispose: () => {
      fence.dispose()
      base.dispose()
    }
  }
}

describeOnPosix.each([
  ['a proven stop', true],
  ['an unproven stop note', false]
])(
  'WSL host transport loop self-test retry and the stop fence after %s',
  { timeout: 20_000 },
  (_kind, proven) => {
    beforeEach(() => {
      _resetWslBackgroundStopFencesForTests()
    })

    it('refuses the fallback wsl.exe when the distro stops during a retried self-test', async () => {
      let stopDuringRetry = (): void => {}
      const cold = coldBootTransport(proven, (attempt) => {
        if (attempt === 2) {
          stopDuringRetry()
        }
      })
      stopDuringRetry = cold.stop
      try {
        expect((await execCommand(cold.transport, 'echo first')).trim()).toBe('first')
        expect(cold.spawned).toEqual(['loop', 'direct'])
        cold.setClock(1_000)
        await expect(execCommand(cold.transport, 'echo second')).rejects.toBeInstanceOf(
          WslDistroNotRunningError
        )
        // The retried loop started before the stop; nothing after it.
        expect(cold.spawned).toEqual(['loop', 'direct', 'loop'])
      } finally {
        cold.dispose()
      }
    })

    it('starts no retry loop for a distro stopped before the retry', async () => {
      const cold = coldBootTransport(proven)
      try {
        expect((await execCommand(cold.transport, 'echo first')).trim()).toBe('first')
        cold.stop()
        cold.setClock(1_000)
        await expect(execCommand(cold.transport, 'echo second')).rejects.toBeInstanceOf(
          WslDistroNotRunningError
        )
        expect(cold.spawned).toEqual(['loop', 'direct'])
      } finally {
        cold.dispose()
      }
    })

    it('lets later commands use loops after a stop refused one during connect', async () => {
      const cold = coldBootTransport(proven)
      try {
        cold.stop()
        // On the shared base the refusal comes from the spawn gate, inside the loop pool's start.
        await expect(execCommand(cold.base, 'echo during')).rejects.toBeInstanceOf(
          WslDistroNotRunningError
        )
        expect(cold.spawned).toEqual([])
        // The connect ends and its fence with it; the next command may try a loop again.
        cold.fence.dispose()
        expect((await execCommand(cold.base, 'echo after')).trim()).toBe('after')
        expect(cold.spawned).toEqual(['loop', 'direct'])
      } finally {
        cold.dispose()
      }
    })
  }
)

describeOnPosix('an unfenced WSL host transport', () => {
  // Review (F22): the pool awaited a spawn proof even with none registered, so same-tick commands
  // each started a loop and all waited out a self-test a cold distro never answers.
  it('starts one loop for same-tick commands, the rest on their own wsl.exe', async () => {
    const spawned: ('loop' | 'direct')[] = []
    const base = createWslOrcadHostTransport({
      target: { kind: 'wsl', id: 'wsl:Ubuntu', distro: 'Ubuntu', label: 'Ubuntu' },
      spawn: (spec) => {
        const args = [...(spec.args ?? [])]
        if (args.includes(WSL_COMMAND_LOOP_ARGV0)) {
          spawned.push('loop')
          return spawnChild(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
            stdio: 'pipe'
          })
        }
        spawned.push('direct')
        const guest = args.slice(args.indexOf('--exec') + 1)
        return spawnChild(guest[0], guest.slice(1), { stdio: 'pipe' })
      },
      user: null,
      commandLoopTiming: { readyTimeoutMs: 10_000 }
    })
    try {
      const runs = ['a', 'b', 'c', 'd'].map((tag) =>
        execCommand(base, `echo ${tag}`).catch(() => null)
      )
      await vi.waitFor(() => expect(spawned).toEqual(['loop', 'direct', 'direct', 'direct']))
      base.dispose()
      await Promise.all(runs)
    } finally {
      base.dispose()
    }
  })
})
