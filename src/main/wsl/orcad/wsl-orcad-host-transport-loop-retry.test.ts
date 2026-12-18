import { spawn as spawnChild } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { WSL_COMMAND_LOOP_ARGV0 } from '../execution/wsl-command-loop'
import { createWslOrcadHostTransport } from './wsl-orcad-host-transport'
import { fenceTransportOnStop, openWslConnectStopFence } from './wsl-orcad-connect-stop-fence'
import { WslDistroNotRunningError } from './wsl-orcad-connection-errors'
import type { WslDistroGateNote } from '../discovery/wsl-background-distro-gate'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

/**
 * A cold-booting distro: every loop wsl.exe outlasts its self-test, and other wsl.exe children run
 * their guest argv with the local sh. `onLoopSpawn` runs as a loop's wsl.exe starts.
 */
function coldBootTransport(onLoopSpawn: (attempt: number) => void = () => {}) {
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
      return spawnChild(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'pipe' })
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
    stop: () => note({ kind: 'stopped', distro: 'Ubuntu', seen: true }),
    setClock: (ms: number) => (clock = ms),
    dispose: () => {
      fence.dispose()
      base.dispose()
    }
  }
}

describeOnPosix(
  'WSL host transport loop self-test retry and the stop fence',
  { timeout: 20_000 },
  () => {
    it('refuses the fallback wsl.exe when the distro stops during a retried self-test', async () => {
      let stopDuringRetry = (): void => {}
      const cold = coldBootTransport((attempt) => {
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
      const cold = coldBootTransport()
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
      const cold = coldBootTransport()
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
