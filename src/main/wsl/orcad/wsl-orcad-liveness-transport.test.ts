import { spawn as spawnChild } from 'node:child_process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import type * as DistroCatalog from '../discovery/distro-catalog'

const wsl = vi.hoisted((): { listed: string[]; probes: number } => ({ listed: [], probes: 0 }))

// Only `wsl -l --running` is faked: the running-list cache, the stop windows and the notes are real.
vi.mock('../discovery/distro-catalog', async (importOriginal) => {
  const { resolveRunningWslDistros } = await import('../discovery/wsl-running-distro-cache')
  return {
    ...(await importOriginal<typeof DistroCatalog>()),
    listRunningWslDistrosAsync: (
      options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
    ) =>
      resolveRunningWslDistros(async () => {
        wsl.probes += 1
        return [...wsl.listed]
      }, options)
  }
})

import {
  noteWslDistroMayHaveStopped,
  noteWslDistroWoken,
  readSettledConfirmedRunningWslDistros
} from '../discovery/wsl-background-distro-gate'
import { readWslGuestIdentity } from '../execution/wsl-guest-process-identity'
import { WSL_COMMAND_LOOP_ARGV0 } from '../execution/wsl-command-loop'
import { createWslOrcadHostTransport } from './wsl-orcad-host-transport'
import type { WslOrcadHostTarget } from './wsl-orcad-host-target'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { fenceTransportOnStop, openWslConnectStopFence } from './wsl-orcad-connect-stop-fence'
import { WslDistroNotRunningError } from './wsl-orcad-connection-errors'
import { withStopFencedWslLivenessTransport } from './wsl-orcad-liveness-transport'
import { openWslOrcadWatch, unverifiableWslOrcadWatch } from './wsl-orcad-watch'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

/**
 * How the stop reaches Orca when `wsl --terminate` lands during a loop self-test: its note (holder
 * exit, bridge) before the loop's wsl.exe ends, one turn after it ends, or never.
 */
type StopOrder = 'note-first' | 'note-after-exit' | 'no-note'

/**
 * `wsl --terminate` while the loop's self-test is in flight: the loop's wsl.exe ends (exit 1 in
 * Windows QA), and the pool falls back to a direct wsl.exe.
 */
function terminatedDuringSelfTest(distro: string, order: StopOrder = 'note-first') {
  const spawned: string[] = []
  const spawn: PipedProcessSpawner = (spec) => {
    const args = [...(spec.args ?? [])]
    if (args.includes(WSL_COMMAND_LOOP_ARGV0)) {
      spawned.push('loop')
      if (order === 'note-first') {
        noteWslDistroMayHaveStopped(distro)
      }
      const loop = spawnChild(process.execPath, ['-e', 'process.exit(1)'], { stdio: 'pipe' })
      if (order === 'note-after-exit') {
        loop.once('close', () => setImmediate(() => noteWslDistroMayHaveStopped(distro)))
      }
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
  // The gate's notes and the list cache are module-wide: each test runs its own distro.
  let distroId = 0
  let distro = ''
  beforeEach(() => {
    distro = `LivenessFence${++distroId}`
    wsl.listed = [distro]
  })

  it('starts no wsl.exe after a terminate during the identity read’s loop self-test', async () => {
    const { target, spawned, createTransport } = terminatedDuringSelfTest(distro)
    const identity = await withStopFencedWslLivenessTransport(
      target,
      (transport) => readWslGuestIdentity(transport, 1234),
      () => null,
      createTransport
    )
    // Unverifiable, never a fallback `cat …/boot_id` that would boot the distro again.
    expect(identity).toBeNull()
    expect(spawned).toEqual(['loop'])
  })

  it('opens no watch bridge for a distro stopped while the watch probe runs', async () => {
    const { target, spawned, createTransport } = terminatedDuringSelfTest(distro)
    const watch = await withStopFencedWslLivenessTransport(
      target,
      async (transport) => {
        noteWslDistroMayHaveStopped(target.distro)
        return openWslOrcadWatch(transport, 4567)
      },
      unverifiableWslOrcadWatch,
      createTransport
    )
    expect(watch.signal).toBe('unverifiable')
    expect(spawned).toEqual([])
  })

  it('refuses a read after a stop heard between the supervisor’s running read and the fence', async () => {
    const { target, spawned, createTransport } = terminatedDuringSelfTest(distro)
    // The supervisor's running read names the distro; then it is terminated before the read starts.
    expect(await readSettledConfirmedRunningWslDistros(distro)).toEqual({
      status: 'confirmed',
      distros: [distro]
    })
    noteWslDistroMayHaveStopped(distro)
    wsl.listed = []
    const identity = await withStopFencedWslLivenessTransport(
      target,
      (transport) => readWslGuestIdentity(transport, 1234),
      () => null,
      createTransport
    )
    expect(identity).toBeNull()
    expect(spawned).toEqual([])
  })

  it('reads at once after a user reconnect woke the distro since the last stop', async () => {
    noteWslDistroMayHaveStopped(distro)
    // The reconnect's launch: no running list since the stop, and none needed.
    noteWslDistroWoken(distro)
    const probesBefore = wsl.probes
    const { target, createTransport } = terminatedDuringSelfTest(distro)
    const read = await withStopFencedWslLivenessTransport(
      target,
      async () => 'read',
      () => 'refused',
      createTransport
    )
    expect(read).toBe('read')
    expect(wsl.probes).toBe(probesBefore)
  })

  for (const order of ['note-after-exit', 'no-note'] as const) {
    it(`starts no fallback wsl.exe for a liveness read when the stop note is ${order}`, async () => {
      const { target, spawned, createTransport } = terminatedDuringSelfTest(distro, order)
      const identity = await withStopFencedWslLivenessTransport(
        target,
        (transport) => readWslGuestIdentity(transport, 1234),
        () => null,
        createTransport
      )
      expect(identity).toBeNull()
      expect(spawned).toEqual(['loop'])
    })

    it(`starts no fallback wsl.exe for a no-boot connect when the stop note is ${order}`, async () => {
      const { target, spawned, createTransport } = terminatedDuringSelfTest(distro, order)
      const fence = openWslConnectStopFence(distro)
      const base = createTransport(target)
      try {
        await expect(
          execCommand(fenceTransportOnStop(base, fence), 'echo during')
        ).rejects.toBeInstanceOf(WslDistroNotRunningError)
        expect(spawned).toEqual(['loop'])
      } finally {
        fence.dispose()
        base.dispose()
      }
    })
  }

  it('still runs a user command (unfenced) after its loop exits during the self-test', async () => {
    const { target, spawned, createTransport } = terminatedDuringSelfTest(distro, 'no-note')
    const base = createTransport(target)
    try {
      expect((await execCommand(base, 'echo user')).trim()).toBe('user')
      expect(spawned).toHaveLength(2)
      expect(spawned[0]).toBe('loop')
    } finally {
      base.dispose()
    }
  })
})
