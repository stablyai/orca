import { spawn as spawnChild, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import type * as DistroCatalog from '../../discovery/distro-catalog'

const wsl = vi.hoisted((): { listed: string[]; probes: number } => ({ listed: [], probes: 0 }))

// Only `wsl -l --running` is faked: the running-list cache, the stop windows and the notes are real.
vi.mock('../../discovery/distro-catalog', async (importOriginal) => {
  const { resolveRunningWslDistros } = await import('../../discovery/wsl-running-distro-cache')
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
  readSettledConfirmedRunningWslDistros
} from '../../discovery/wsl-background-distro-gate'
import { readWslGuestIdentity } from '../../execution/wsl-guest-process-identity'
import { runAsWslUserAct } from '../../filesystem/wsl-unc-access-gate'
import { WSL_COMMAND_LOOP_ARGV0, WSL_COMMAND_LOOP_SCRIPT } from '../../execution/wsl-command-loop'
import {
  createWslOrcadHostTransport,
  type WslOrcadHostTransportOptions
} from '../wsl-orcad-host-transport'
import type { WslOrcadHostTarget } from '../wsl-orcad-host-target'
import { execCommand } from '../../../ssh/remote-exec/remote-exec-command'
import {
  openWslConnectStopFence,
  wslConnectDeploySpawns
} from '../connection/wsl-orcad-connect-stop-fence'
import {
  gateTransportOnBackgroundStops,
  holdBackgroundStopFence
} from '../wsl-orcad-background-stop-fences'
import type { OrcadHostTransport } from '../../../managed-server/install/orcad-host-transport'
import { WslDistroNotRunningError } from '../connection/wsl-orcad-connection-errors'
import { withStopFencedWslLivenessTransport } from './wsl-orcad-liveness-transport'
import { readWslFoldersAbsent } from '../../../ipc/wsl/wsl-move-new-host-folders'
import { isWslDistroWitnessedRunning } from '../../execution/wsl-running-witness'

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

  it('never starts a distro for the move’s folder check once it stopped unreported', async () => {
    const { target, spawned, createTransport } = wslStandIn(distro)
    const paths = [tmpdir(), join(tmpdir(), `${distro}-gone`)]
    // As in a user's Retry of the move, whose reads may start the distro.
    const check = () =>
      runAsWslUserAct(distro, () => readWslFoldersAbsent(target.id, distro, paths, createTransport))
    expect(await check()).toEqual(new Set([paths[1]]))
    expect(spawned).toHaveLength(1)
    // `wsl --terminate` after the move's Git listings, with no note to Orca.
    wsl.listed = []
    await expect(check()).rejects.toThrow(WslDistroNotRunningError)
    expect(spawned).toHaveLength(1)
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
})

// QA: `wsl --terminate` with no Orca wsl.exe in the distro leaves no note or mark, so a
// background sequence's next wsl.exe must wait for a running list probed after it was asked for.
describeOnPosix('a background wsl.exe after a stop nothing reported yet', () => {
  let distroId = 0
  let distro = ''
  beforeEach(() => {
    distro = `UnreportedStop${++distroId}`
    wsl.listed = [distro]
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

  it('never starts a distro stopped from outside 30 s after a reconnect', async () => {
    const { target, spawned, createTransport } = wslStandIn(distro)
    // The past is faked, not the present: test files share one process, and its list cache.
    const now = performance.now.bind(performance)
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() - 30_000)
    try {
      await runAsWslUserAct(distro, () => readSettledConfirmedRunningWslDistros(distro))
    } finally {
      clock.mockRestore()
    }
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
})
