import { spawn as spawnChild } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { noteWslDistroMayHaveStopped } from '../discovery/wsl-background-distro-gate'
import { readWslGuestIdentity } from '../execution/wsl-guest-process-identity'
import { WSL_COMMAND_LOOP_ARGV0 } from '../execution/wsl-command-loop'
import { createWslOrcadHostTransport } from './wsl-orcad-host-transport'
import type { WslOrcadHostTarget } from './wsl-orcad-host-target'
import { withStopFencedWslLivenessTransport } from './wsl-orcad-liveness-transport'
import { openWslOrcadWatch } from './wsl-orcad-watch'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

/**
 * `wsl --terminate` while the identity read's loop self-test is in flight: the stop is heard, then
 * the loop's wsl.exe ends (exit 1 in Windows QA), and the pool falls back to a direct wsl.exe.
 */
function terminatedDuringSelfTest(distro: string) {
  const spawned: string[] = []
  const spawn: PipedProcessSpawner = (spec) => {
    const args = [...(spec.args ?? [])]
    if (args.includes(WSL_COMMAND_LOOP_ARGV0)) {
      spawned.push('loop')
      const loop = spawnChild(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: 'pipe'
      })
      loop.once('spawn', () => {
        noteWslDistroMayHaveStopped(distro)
        loop.kill()
      })
      return loop
    }
    spawned.push(args.slice(args.indexOf('--exec') + 1).join(' '))
    const guest = args.slice(args.indexOf('--exec') + 1)
    return spawnChild(guest[0], guest.slice(1), { stdio: 'pipe' })
  }
  const target: WslOrcadHostTarget = { kind: 'wsl', id: `wsl:${distro}`, distro, label: distro }
  const createTransport = (next: WslOrcadHostTarget) =>
    createWslOrcadHostTransport({
      target: next,
      spawn,
      user: null,
      commandLoopTiming: { readyTimeoutMs: 10_000 }
    })
  return { target, spawned, createTransport }
}

describeOnPosix('WSL liveness transport and the stop fence', () => {
  it('starts no wsl.exe after a terminate during the identity read’s loop self-test', async () => {
    const { target, spawned, createTransport } = terminatedDuringSelfTest('LivenessFenceA')
    const identity = await withStopFencedWslLivenessTransport(
      target,
      (transport) => readWslGuestIdentity(transport, 1234),
      createTransport
    )
    // Unverifiable, never a fallback `cat …/boot_id` that would boot the distro again.
    expect(identity).toBeNull()
    expect(spawned).toEqual(['loop'])
  })

  it('opens no watch bridge for a distro stopped while the watch probe runs', async () => {
    const { target, spawned, createTransport } = terminatedDuringSelfTest('LivenessFenceB')
    const watch = await withStopFencedWslLivenessTransport(
      target,
      async (transport) => {
        noteWslDistroMayHaveStopped(target.distro)
        return openWslOrcadWatch(transport, 4567)
      },
      createTransport
    )
    expect(watch.signal).toBe('unverifiable')
    expect(spawned).toEqual([])
  })
})
