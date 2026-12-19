import { spawn as spawnChild, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  readSettledConfirmedRunningWslDistros,
  wasWslDistroMayHaveStoppedSince
} from '../discovery/wsl-background-distro-gate'
import { readWslGuestIdentity } from '../execution/wsl-guest-process-identity'
import { runAsWslUserAct } from '../filesystem/wsl-unc-access-gate'
import { WSL_COMMAND_LOOP_ARGV0, WSL_COMMAND_LOOP_SCRIPT } from '../execution/wsl-command-loop'
import {
  createWslOrcadHostTransport,
  type WslOrcadHostTransportOptions
} from './wsl-orcad-host-transport'
import type { WslOrcadHostTarget } from './wsl-orcad-host-target'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import {
  fenceTransportOnStop,
  openWslConnectStopFence,
  wslConnectDeploySpawns
} from './wsl-orcad-connect-stop-fence'
import {
  gateTransportOnBackgroundStops,
  holdBackgroundStopFence
} from './wsl-orcad-background-stop-fences'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import { WslDistroNotRunningError } from './wsl-orcad-connection-errors'
import { withStopFencedWslLivenessTransport } from './wsl-orcad-liveness-transport'
import { openWslOrcadWatch, unverifiableWslOrcadWatch } from './wsl-orcad-watch'
import { createWslDistroHolder } from '../discovery/wsl-distro-holder'
import { isWslDistroWitnessedRunning } from '../execution/wsl-running-witness'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

/**
 * How the stop reaches Orca when `wsl --terminate` lands during a loop self-test: its note (holder
 * exit, bridge) one turn after the loop's wsl.exe ends, or never (an adopted holder, no bridges).
 */
type StopOrder = 'note-after-exit' | 'no-note'

/**
 * A distro's wsl.exe stand-ins: a loop whose wsl.exe ends before it answers (exit 1, as a
 * terminate gave in Windows QA), and direct commands run by the local sh.
 */
function wslStandIn(
  distro: string,
  order: StopOrder = 'no-note',
  answeringLoop?: { tempDir: string }
) {
  const spawned: string[] = []
  const loops: ChildProcess[] = []
  const spawn: PipedProcessSpawner = (spec) => {
    const args = [...(spec.args ?? [])]
    const argv0 = args.indexOf(WSL_COMMAND_LOOP_ARGV0)
    if (argv0 !== -1) {
      spawned.push('loop')
      const loop = answeringLoop
        ? spawnChild('sh', ['-c', WSL_COMMAND_LOOP_SCRIPT, ...args.slice(argv0)], {
            env: { ...process.env, TMPDIR: answeringLoop.tempDir },
            stdio: 'pipe'
          })
        : spawnChild(process.execPath, ['-e', 'process.exit(1)'], { stdio: 'pipe' })
      // A loop that never answers stands in for a terminate: WSL lists the distro no more.
      if (!answeringLoop) {
        wsl.listed = []
      }
      loops.push(loop)
      if (order === 'note-after-exit') {
        loop.once('close', () => setImmediate(() => noteWslDistroMayHaveStopped(distro)))
      }
      return loop
    }
    const guest = args.slice(args.indexOf('--exec') + 1)
    spawned.push(guest.join(' '))
    return spawnChild(guest[0], guest.slice(1), { stdio: 'pipe' })
  }
  const target: WslOrcadHostTarget = { kind: 'wsl', id: `wsl:${distro}`, distro, label: distro }
  const createTransport = (options: WslOrcadHostTransportOptions) =>
    createWslOrcadHostTransport({
      ...options,
      spawn,
      user: null,
      commandLoopTiming: { readyTimeoutMs: 10_000 }
    })
  return { target, spawned, loops, createTransport }
}

describeOnPosix('WSL liveness transport and the stop fence', () => {
  // The gate's notes and the list cache are module-wide: each test runs its own distro.
  let distroId = 0
  let distro = ''
  beforeEach(() => {
    distro = `LivenessFence${++distroId}`
    wsl.listed = [distro]
  })

  it('refuses the next read under a held background fence once a read died unasked', async () => {
    const { target, spawned, createTransport } = wslStandIn(distro)
    // Recovery's arm: its fence is held, and `wsl --terminate` kills its identity read first.
    const fence = openWslConnectStopFence(distro)
    holdBackgroundStopFence(distro, fence)
    const read = (transport: OrcadHostTransport) =>
      execCommand(transport, 'exit 3').then(
        () => 'ran',
        (error: unknown) => (error instanceof WslDistroNotRunningError ? 'refused' : 'failed')
      )
    try {
      expect(
        await withStopFencedWslLivenessTransport(target, read, () => 'gone', createTransport)
      ).toBe('failed')
      // The stop has no note yet; the list read past the death no longer names the distro, so the
      // next read is refused before its transport exists.
      wsl.listed = []
      expect(
        await withStopFencedWslLivenessTransport(target, read, () => 'gone', createTransport)
      ).toBe('gone')
      expect(spawned).toHaveLength(1)
    } finally {
      fence.dispose()
    }
  })

  it('proves the distro runs past a death marked under a fence released since (a verify)', async () => {
    const { target, spawned, createTransport } = wslStandIn(distro)
    // A no-boot connect's arm: its fence is held while `wsl --terminate` kills its read.
    const fence = openWslConnectStopFence(distro)
    holdBackgroundStopFence(distro, fence)
    const read = (transport: OrcadHostTransport) =>
      execCommand(transport, 'exit 3').then(
        () => 'ran',
        () => 'failed'
      )
    expect(
      await withStopFencedWslLivenessTransport(target, read, () => 'gone', createTransport)
    ).toBe('failed')
    // The connect failed and released its fence; liveness's verify then reads with none held.
    fence.dispose()
    wsl.listed = []
    expect(
      await withStopFencedWslLivenessTransport(target, read, () => 'gone', createTransport)
    ).toBe('gone')
    expect(spawned).toHaveLength(1)
  })

  it('latches a no-boot fence when a running list stops naming the distro', async () => {
    const fence = openWslConnectStopFence(distro)
    try {
      await readSettledConfirmedRunningWslDistros(distro)
      expect(() => fence.assertNotStopped()).not.toThrow()
      // `wsl --terminate`: the next confirmed list omits it, which proves the stop.
      wsl.listed = []
      await readSettledConfirmedRunningWslDistros(distro, performance.now())
      expect(() => fence.assertNotStopped()).toThrow(WslDistroNotRunningError)
    } finally {
      fence.dispose()
    }
  })

  it('reads identity with exactly one wsl.exe and no command loop', async () => {
    const { target, spawned, createTransport } = wslStandIn(distro)
    await withStopFencedWslLivenessTransport(
      target,
      (transport) => readWslGuestIdentity(transport, 1234),
      () => null,
      createTransport
    )
    expect(spawned).toHaveLength(1)
    expect(spawned[0]).toContain('boot_id')
  })

  it('opens no watch bridge for a distro stopped while the watch probe runs', async () => {
    const { target, spawned, createTransport } = wslStandIn(distro)
    const watch = await withStopFencedWslLivenessTransport(
      target,
      async (transport) => {
        noteWslDistroMayHaveStopped(target.distro)
        wsl.listed = []
        return openWslOrcadWatch(transport, 4567)
      },
      unverifiableWslOrcadWatch,
      createTransport
    )
    expect(watch.signal).toBe('unverifiable')
    expect(spawned).toEqual([])
  })

  it('refuses a read after a stop heard between the supervisor’s running read and the fence', async () => {
    const { target, spawned, createTransport } = wslStandIn(distro)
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

  it('reads at once after a user act begun since the last stop succeeded (reconnect, arm)', async () => {
    noteWslDistroMayHaveStopped(distro)
    // The user's reconnect starts after the stop and succeeds: it started the distro.
    await runAsWslUserAct(distro, async () => {})
    const probesBefore = wsl.probes
    const { target, createTransport } = wslStandIn(distro)
    const read = await withStopFencedWslLivenessTransport(
      target,
      async () => 'read',
      () => 'refused',
      createTransport
    )
    expect(read).toBe('read')
    expect(wsl.probes).toBe(probesBefore)
  })

  it('reads at once inside a user act on the distro (arm within the user’s connect)', async () => {
    noteWslDistroMayHaveStopped(distro)
    const probesBefore = wsl.probes
    const { target, createTransport } = wslStandIn(distro)
    const read = await runAsWslUserAct(distro, () =>
      withStopFencedWslLivenessTransport(
        target,
        async () => 'read',
        () => 'refused',
        createTransport
      )
    )
    expect(read).toBe('read')
    expect(wsl.probes).toBe(probesBefore)
  })

  it('re-proves running after a user act that failed across a terminate', async () => {
    const { target, spawned, createTransport } = wslStandIn(distro)
    // The act starts, `wsl --terminate` is noted, the act throws: its settle still stamps a wake.
    await expect(
      runAsWslUserAct(distro, async () => {
        noteWslDistroMayHaveStopped(distro)
        wsl.listed = []
        throw new Error('act failed')
      })
    ).rejects.toThrow('act failed')
    const identity = await withStopFencedWslLivenessTransport(
      target,
      (transport) => readWslGuestIdentity(transport, 1234),
      () => null,
      createTransport
    )
    expect(identity).toBeNull()
    expect(spawned).toEqual([])
  })

  for (const order of ['note-after-exit', 'no-note'] as const) {
    it(`starts no fallback wsl.exe for a no-boot connect when the stop note is ${order}`, async () => {
      const { target, spawned, createTransport } = wslStandIn(distro, order)
      const fence = openWslConnectStopFence(distro)
      const base = createTransport({ target })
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

  it('starts no replacement loop for a no-boot connect after its ready loop dies unasked', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-wsl-loop-'))
    const { target, spawned, loops, createTransport } = wslStandIn(distro, 'no-note', { tempDir })
    const fence = openWslConnectStopFence(distro)
    const base = createTransport({ target })
    const fenced = fenceTransportOnStop(base, fence)
    try {
      expect((await execCommand(fenced, 'echo first')).trim()).toBe('first')
      // `wsl --terminate` while the ready loop idles in the pool; nothing else notes the stop.
      const closed = once(loops[0], 'close')
      wsl.listed = []
      // The shell can defer its TERM trap until the pool has retired it. Terminate it outright.
      loops[0].kill('SIGKILL')
      await closed
      await expect(execCommand(fenced, 'echo second')).rejects.toBeInstanceOf(
        WslDistroNotRunningError
      )
      expect(spawned).toEqual(['loop'])
    } finally {
      fence.dispose()
      base.dispose()
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('still runs a user command (unfenced) after its loop exits, and notes no stop', async () => {
    const { target, spawned, createTransport } = wslStandIn(distro)
    const since = performance.now()
    const base = createTransport({ target })
    try {
      expect((await execCommand(base, 'echo user')).trim()).toBe('user')
      expect(spawned).toHaveLength(2)
      expect(spawned[0]).toBe('loop')
      expect(wasWslDistroMayHaveStoppedSince(distro, since)).toBe(false)
    } finally {
      base.dispose()
    }
  })
})

// QA (F22): `wsl --terminate` with no Orca wsl.exe in the distro leaves no note or mark, so a
// background sequence's next wsl.exe must wait for a running list probed after it was asked for.
describeOnPosix('a background wsl.exe after a stop nothing reported yet', () => {
  let distroId = 0
  let distro = ''
  beforeEach(() => {
    distro = `UnreportedStop${++distroId}`
    wsl.listed = [distro]
  })

  it.each([
    ['a new command loop', true],
    ['a direct command', false]
  ])('refuses %s of a no-boot connect once the list omits the distro', async (_kind, loops) => {
    const { target, spawned, createTransport } = wslStandIn(distro)
    const fence = openWslConnectStopFence(distro)
    holdBackgroundStopFence(distro, fence)
    const base = createTransport({ target, commandLoops: loops })
    try {
      wsl.listed = []
      await expect(
        execCommand(fenceTransportOnStop(base, fence), 'echo during')
      ).rejects.toBeInstanceOf(WslDistroNotRunningError)
      expect(spawned).toEqual([])
    } finally {
      fence.dispose()
      base.dispose()
    }
  })

  it('needs no list read while a live loop witnesses the distro runs', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-wsl-witness-'))
    const { target, spawned, createTransport } = wslStandIn(distro, 'no-note', { tempDir })
    const fence = openWslConnectStopFence(distro)
    holdBackgroundStopFence(distro, fence)
    const base = createTransport({ target })
    const fenced = fenceTransportOnStop(base, fence)
    try {
      expect((await execCommand(fenced, 'echo first')).trim()).toBe('first')
      // A list read now would refuse: the direct command passes only on the live loop's witness.
      wsl.listed = []
      const direct = await fenced.exec('echo direct')
      direct.resume()
      await once(direct, 'close')
      expect(spawned).toEqual(['loop', 'sh -c echo direct'])
    } finally {
      fence.dispose()
      base.dispose()
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it("keeps a loop as the dials' witness while any background fence is held, then ends it", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-wsl-witness-'))
    const { target, spawned, loops, createTransport } = wslStandIn(distro, 'no-note', {
      tempDir
    })
    // The launch's outer fence outlives the connect's own, which its deploy runs under.
    const outer = openWslConnectStopFence(distro)
    holdBackgroundStopFence(distro, outer)
    const transport = createTransport({ target })
    const spawns = wslConnectDeploySpawns(
      distro,
      transport,
      {},
      { requireRunning: async () => true }
    )
    try {
      const deploy = spawns.options.createTransport!(target)
      expect((await execCommand(deploy, 'echo deploy')).trim()).toBe('deploy')
      deploy.dispose?.()
      spawns.dispose()
      // A list read now would refuse: the dial passes only on the deploy's loop, still alive.
      wsl.listed = []
      const dial = await gateTransportOnBackgroundStops(transport, distro).exec('echo dial')
      dial.resume()
      await once(dial, 'close')
      expect(spawned).toEqual(['loop', 'sh -c echo dial'])
      outer.dispose()
      // Ended with the last fence: its wsl.exe is asked to exit, and witnesses nothing meanwhile.
      expect(loops[0].stdin?.writableEnded).toBe(true)
      expect(isWslDistroWitnessedRunning(distro)).toBe(false)
    } finally {
      spawns.dispose()
      outer.dispose()
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it("takes no witness from an ungated transport's loop, whose exit notes nothing", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-wsl-witness-'))
    const { target, spawned, createTransport } = wslStandIn(distro, 'no-note', { tempDir })
    const ungated = createTransport({ target })
    const fence = openWslConnectStopFence(distro)
    holdBackgroundStopFence(distro, fence)
    const base = createTransport({ target, commandLoops: false })
    try {
      expect((await execCommand(ungated, 'echo first')).trim()).toBe('first')
      wsl.listed = []
      await expect(
        execCommand(fenceTransportOnStop(base, fence), 'echo direct')
      ).rejects.toBeInstanceOf(WslDistroNotRunningError)
      expect(spawned).toEqual(['loop'])
    } finally {
      fence.dispose()
      base.dispose()
      ungated.dispose()
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  // A stop while the main thread stalls (a long sync task, a breakpoint) leaves the witness's exit
  // queued behind the next fenced spawn: the witness looks alive, but only a list can answer.
  it.each([
    ['a loop witness, for the fenced transport', 'loop', 'fenced'],
    ['a loop witness, for a listener dial', 'loop', 'dial'],
    ['a holder witness, for a listener dial', 'holder', 'dial']
  ] as const)('refuses past %s whose wsl.exe died in a stall', async (_case, witness, via) => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-wsl-witness-'))
    const { target, spawned, loops, createTransport } = wslStandIn(distro, 'no-note', { tempDir })
    const fence = openWslConnectStopFence(distro)
    holdBackgroundStopFence(distro, fence)
    const deploy = createTransport({ target })
    const listener = createTransport({ target, commandLoops: false })
    const holderChild: { current: ChildProcess | null } = { current: null }
    try {
      if (witness === 'loop') {
        expect((await execCommand(fenceTransportOnStop(deploy, fence), 'echo up')).trim()).toBe(
          'up'
        )
      } else {
        const holder = createWslDistroHolder({
          userDataPath: tempDir,
          queryProcess: async () => ({ status: 'missing' }),
          spawnHolder: () =>
            (holderChild.current = spawnChild('sleep', ['30'], { stdio: 'ignore' })),
          listRunningDistros: async () => [distro]
        })
        expect(await holder.ensureHeld(distro)).toMatchObject({ outcome: 'spawned' })
      }
      const before = [...spawned]
      ;(witness === 'loop' ? loops[0] : holderChild.current)?.kill('SIGKILL')
      wsl.listed = []
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300)
      const spawn =
        via === 'fenced'
          ? fenceTransportOnStop(deploy, fence).exec('echo after')
          : execCommand(gateTransportOnBackgroundStops(listener, distro), 'echo after')
      await expect(spawn).rejects.toBeInstanceOf(WslDistroNotRunningError)
      expect(spawned).toEqual(before)
    } finally {
      holderChild.current?.kill('SIGKILL')
      fence.dispose()
      deploy.dispose()
      listener.dispose()
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it("refuses a listener dial while a background sequence's fence is held", async () => {
    const { target, spawned, createTransport } = wslStandIn(distro)
    const fence = openWslConnectStopFence(distro)
    holdBackgroundStopFence(distro, fence)
    const base = createTransport({ target, commandLoops: false })
    try {
      wsl.listed = []
      await expect(
        execCommand(gateTransportOnBackgroundStops(base, distro), 'echo dial')
      ).rejects.toBeInstanceOf(WslDistroNotRunningError)
      expect(spawned).toEqual([])
    } finally {
      fence.dispose()
      base.dispose()
    }
  })

  it('reads nothing for a dial with no background fence held, or inside a user act', async () => {
    const { target, createTransport } = wslStandIn(distro)
    const base = createTransport({ target, commandLoops: false })
    const dials = gateTransportOnBackgroundStops(base, distro)
    // A stale list says stopped: only a read would refuse these dials.
    wsl.listed = []
    const fence = openWslConnectStopFence(distro)
    try {
      expect((await execCommand(dials, 'echo steady')).trim()).toBe('steady')
      holdBackgroundStopFence(distro, fence)
      await runAsWslUserAct(distro, async () => {
        expect((await execCommand(dials, 'echo user')).trim()).toBe('user')
      })
    } finally {
      fence.dispose()
      base.dispose()
    }
  })
})
