// Which wsl.exe exits count as a possible terminate, and how the running read after one answers.
import { once } from 'node:events'
import { connect } from 'node:net'
import { Duplex, PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'

const reads = vi.hoisted(
  (): {
    states: ('running' | 'stopped' | 'unverifiable')[]
    startedAfter: (number | undefined)[]
    /** Each read's `retryUnverifiable`: whether it may bypass the list's failure backoff. */
    retries: (boolean | undefined)[]
    sleptUntil: number[]
    /** When set, the next read waits for it (a read still in flight). */
    hold: Promise<void> | null
    /** What a background spawn's fresh list read (no death to confirm) answers. */
    fresh: 'running' | 'stopped' | 'unverifiable'
  } => ({ states: [], startedAfter: [], retries: [], sleptUntil: [], hold: null, fresh: 'running' })
)

// The running list and the confirm-window sleep are faked: no wsl.exe, no wall-clock wait.
vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async (
    _distro: string,
    options: { startedAfter?: number; retryUnverifiable?: boolean } = {}
  ) => {
    if (options.retryUnverifiable === undefined) {
      return reads.fresh
    }
    reads.startedAfter.push(options.startedAfter)
    reads.retries.push(options.retryUnverifiable)
    const hold = reads.hold
    reads.hold = null
    await hold
    return reads.states.shift() ?? 'unverifiable'
  }
}))
vi.mock('../discovery/wsl-distro-stop-window', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sleepUntilPerformanceTime: async (at: number) => {
    reads.sleptUntil.push(at)
  }
}))

import { listenOrcadStdioBridge } from '../../managed-server/lifecycle/orcad-stdio-bridge-listener'
import { ORCAD_STDIO_BRIDGE_READY } from '../../managed-server/lifecycle/orcad-stdio-bridge-script'
import {
  noteWslDistroMayHaveStopped,
  WSL_STOP_CONFIRM_MS
} from '../discovery/wsl-background-distro-gate'
import { confirmWslDistroRunsPastDeath } from './wsl-orcad-background-death-check'
import {
  _resetWslBackgroundStopFencesForTests,
  assertBackgroundStillRunning,
  assertRunningPastUnaskedDeaths,
  gateTransportOnBackgroundStops,
  holdBackgroundStopFence,
  noteBackgroundSpawnDiedUnasked,
  noteUserConnectRunning
} from './wsl-orcad-background-stop-fences'
import { runAsWslUserAct } from '../discovery/wsl-user-act-scope'
import {
  ADOPTED_HOLDER_POLL_MS,
  openWslConnectStopFence,
  wslConnectDeploySpawns
} from './wsl-orcad-connect-stop-fence'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import {
  WslDistroConfirmedStoppedError,
  WslDistroNotRunningError,
  WslDistroUnverifiableConnectError
} from './wsl-orcad-connection-errors'

function reset(states: ('running' | 'stopped' | 'unverifiable')[]): void {
  _resetWslBackgroundStopFencesForTests()
  reads.states = [...states]
  reads.startedAfter.length = 0
  reads.retries.length = 0
  reads.sleptUntil.length = 0
  reads.hold = null
  reads.fresh = 'running'
}

const FIRST = { retryUnverifiable: true }

describe('the running read after an unasked wsl.exe death', () => {
  it('answers stopped from a first list that no longer names the distro', async () => {
    reset(['stopped'])
    expect(await confirmWslDistroRunsPastDeath('Ubuntu', 100, FIRST)).toBe('stopped')
    expect(reads.startedAfter).toEqual([100])
    expect(reads.sleptUntil).toEqual([])
  })

  it('takes a list naming it as running only past the confirm window', async () => {
    // WSL lists a distro until its terminate is done: the first "running" proves nothing.
    reset(['running', 'stopped'])
    expect(await confirmWslDistroRunsPastDeath('Ubuntu', 100, FIRST)).toBe('stopped')
    reset(['running', 'running'])
    expect(await confirmWslDistroRunsPastDeath('Ubuntu', 100, FIRST)).toBe('running')
    expect(reads.sleptUntil).toEqual([100 + WSL_STOP_CONFIRM_MS])
    expect(reads.startedAfter).toEqual([100, 100 + WSL_STOP_CONFIRM_MS])
    expect(reads.retries).toEqual([true, true])
  })
})

function gatedDials(distro: string) {
  const channels: RemoteCommandChannel[] = []
  const transport: OrcadHostTransport = {
    exec: async () => {
      const channel: RemoteCommandChannel = Object.assign(new PassThrough(), {
        stdin: new PassThrough(),
        stderr: new PassThrough(),
        close: () => {}
      })
      channels.push(channel)
      return channel
    },
    writeFile: async () => {},
    uploadDirectory: async () => {},
    usesSystemSshTransport: () => false,
    getConnectGeneration: () => 0,
    getTarget: () => ({ kind: 'wsl', id: `wsl:${distro}`, distro, label: distro })
  }
  const fence = openWslConnectStopFence(distro)
  holdBackgroundStopFence(distro, fence)
  return { gated: gateTransportOnBackgroundStops(transport, distro), channels, fence }
}

describe("a background dial's exit", () => {
  it('is no possible stop when it exits 0 or the desktop closed it first', async () => {
    reset([])
    const { gated, channels, fence } = gatedDials('AskedDistro')
    try {
      ;(await gated.exec('bridge')).emit('exit', 0, null)
      const closed = await gated.exec('bridge')
      closed.close()
      closed.emit('exit', null, 'SIGTERM')
      await gated.exec('bridge')
      expect(channels).toHaveLength(3)
      expect(reads.startedAfter).toEqual([])
    } finally {
      fence.dispose()
    }
  })

  it('is no possible stop when our own abort destroyed it, but is when a failed write did', async () => {
    reset(['stopped'])
    const { gated, channels, fence } = gatedDials('DestroyDistro')
    try {
      const aborted = await gated.exec('bridge')
      aborted.on('error', () => {})
      aborted.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      aborted.emit('exit', null, 'SIGTERM')
      await gated.exec('bridge')
      expect(reads.startedAfter).toEqual([])
      const broken = channels[1]
      broken.on('error', () => {})
      // A write into a wsl.exe the terminate killed fails, and the stream destroys the channel.
      broken.destroy(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
      broken.emit('exit', 1, null)
      await expect(gated.exec('bridge')).rejects.toBeInstanceOf(WslDistroNotRunningError)
    } finally {
      fence.dispose()
    }
  })

  it('makes the next dial prove the distro runs when it dies unasked', async () => {
    reset(['stopped'])
    const { gated, channels, fence } = gatedDials('UnaskedDistro')
    try {
      ;(await gated.exec('bridge')).emit('exit', 1, null)
      await expect(gated.exec('bridge')).rejects.toBeInstanceOf(WslDistroNotRunningError)
      expect(channels).toHaveLength(1)
      // The proven stop tripped the fence: later dials refuse without another read.
      await expect(gated.exec('bridge')).rejects.toBeInstanceOf(WslDistroNotRunningError)
      expect(reads.startedAfter).toHaveLength(1)
    } finally {
      fence.dispose()
    }
  })

  it('refuses only this dial when the read is unverifiable, and asks again next time', async () => {
    reset(['unverifiable', 'running', 'running'])
    const { gated, channels, fence } = gatedDials('FlakyDistro')
    try {
      ;(await gated.exec('bridge')).emit('exit', 1, null)
      // No answer is no stop: refused as unverifiable, with no stop note.
      await expect(gated.exec('bridge')).rejects.toBeInstanceOf(WslDistroUnverifiableConnectError)
      await gated.exec('bridge')
      expect(channels).toHaveLength(2)
    } finally {
      fence.dispose()
    }
  })
})

// Review: the mark must outlive the fences, waiters must see newer deaths, and the listener's own
// teardown (output end, socket end, the client's close) must not pass a terminate off as asked.
describe('an unasked death mark', () => {
  it('survives an unverifiable read and the fence that heard it, for the next attempt', async () => {
    reset(['unverifiable'])
    const first = gatedDials('RetryDistro')
    ;(await first.gated.exec('bridge')).emit('exit', 1, null)
    await expect(first.gated.exec('bridge')).rejects.toBeInstanceOf(
      WslDistroUnverifiableConnectError
    )
    first.fence.dispose()
    // The retry's own fence: the death still has to be proven past before it spawns.
    reads.states = ['stopped']
    const retry = gatedDials('RetryDistro')
    try {
      await expect(retry.gated.exec('bridge')).rejects.toBeInstanceOf(WslDistroNotRunningError)
      expect(retry.channels).toHaveLength(0)
    } finally {
      retry.fence.dispose()
    }
  })

  it("moves to a stop note's time rather than clearing, so a list past the note must prove it", async () => {
    reset(['running', 'running'])
    let clock = 1_000
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const { gated, fence } = gatedDials('NotedDistro')
    try {
      ;(await gated.exec('bridge')).emit('exit', 1, null)
      clock = 2_000
      noteWslDistroMayHaveStopped('NotedDistro')
      fence.dispose()
      clock = 3_000
      const next = gatedDials('NotedDistro')
      try {
        await next.gated.exec('bridge')
        // A stopping distro still lists: only a read started a window past the note proves it runs.
        expect(reads.startedAfter).toEqual([2_000, 2_000 + WSL_STOP_CONFIRM_MS])
      } finally {
        next.fence.dispose()
      }
    } finally {
      now.mockRestore()
      fence.dispose()
    }
  })

  it("stays at the death's time on a guest shell's own exit (a closed terminal)", async () => {
    reset(['running', 'running'])
    let clock = 1_000
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const { gated, fence } = gatedDials('ShellDistro')
    try {
      ;(await gated.exec('bridge')).emit('exit', 1, null)
      clock = 2_000
      noteWslDistroMayHaveStopped('ShellDistro', { shellExit: true })
      fence.dispose()
      const next = gatedDials('ShellDistro')
      try {
        await next.gated.exec('bridge')
        expect(reads.startedAfter).toEqual([1_000, 1_000 + WSL_STOP_CONFIRM_MS])
      } finally {
        next.fence.dispose()
      }
    } finally {
      now.mockRestore()
      fence.dispose()
    }
  })

  it('keeps an unverifiable death on the backoff when a stop note moves it', async () => {
    reset(['unverifiable', 'unverifiable'])
    const { gated, fence } = gatedDials('MovedMuteDistro')
    try {
      ;(await gated.exec('bridge')).emit('exit', 1, null)
      await expect(gated.exec('bridge')).rejects.toBeInstanceOf(WslDistroUnverifiableConnectError)
      // The same death, moved by a note heard in another sequence: no second bypass.
      fence.dispose()
      noteWslDistroMayHaveStopped('MovedMuteDistro')
      const next = gatedDials('MovedMuteDistro')
      try {
        await expect(next.gated.exec('bridge')).rejects.toBeInstanceOf(
          WslDistroUnverifiableConnectError
        )
        expect(reads.retries).toEqual([true, false])
      } finally {
        next.fence.dispose()
      }
    } finally {
      fence.dispose()
    }
  })

  it('holds no-boot work on a stop note only until a list proves the distro runs', async () => {
    // QA: right after orcad was killed, its bridge closing and an old pane's shell exit refused
    // the reconnect to a distro that ran throughout.
    reset(['running', 'running'])
    const fence = openWslConnectStopFence('NoteOnlyDistro')
    holdBackgroundStopFence('NoteOnlyDistro', fence)
    try {
      noteWslDistroMayHaveStopped('NoteOnlyDistro', { shellExit: true })
      await assertBackgroundStillRunning('NoteOnlyDistro')
      expect(reads.startedAfter).toEqual([])
      noteWslDistroMayHaveStopped('NoteOnlyDistro')
      await fence.proveRunning()
      expect(reads.startedAfter).toHaveLength(2)
      expect(() => fence.assertNotStopped()).not.toThrow()
    } finally {
      fence.dispose()
    }
  })

  it.each(['holder', 'command', 'deploy re-check'] as const)(
    'proves the distro runs past a stop note before a no-boot connect starts its %s',
    async (entry) => {
      reset(['stopped'])
      const distro = `NoBootEntry-${entry}`
      const started: string[] = []
      const { gated } = gatedDials(distro)
      const transport: OrcadHostTransport = Object.create(gated, {
        exec: { value: async () => started.push('command') }
      })
      const holder: WslDistroHolder = {
        ensureHeld: async (_distro, options) => {
          if (await options?.requireRunning?.()) {
            started.push('holder')
          }
          throw new Error('no holder record in this test')
        },
        adoptHolders: async () => [],
        release: async () => 'exited',
        releaseAll: async () => [],
        holderState: async () => 'exited'
      }
      const spawns = wslConnectDeploySpawns(
        distro,
        transport,
        { holder },
        { requireRunning: async () => true }
      )
      try {
        // A link or loop ended: no proof of a stop, but the list read past it omits the distro.
        noteWslDistroMayHaveStopped(distro)
        const run = {
          holder: () => spawns.options.holder!.ensureHeld(distro),
          command: () =>
            spawns.options.createTransport!({
              kind: 'wsl',
              id: `wsl:${distro}`,
              distro,
              label: distro
            }).exec('true'),
          'deploy re-check': () => spawns.options.requireRunning!()
        }[entry]
        await expect(run()).rejects.toBeInstanceOf(WslDistroConfirmedStoppedError)
        expect(started).toEqual([])
      } finally {
        spawns.dispose()
      }
    }
  )

  it.each(['holder', 'listener dial'] as const)(
    'reads the running list before a no-boot %s, though no stop was heard',
    async (entry) => {
      reset([])
      reads.fresh = 'stopped'
      const distro = `UnheardStop-${entry}`
      const started: string[] = []
      const { gated, channels, fence } = gatedDials(distro)
      const holder: WslDistroHolder = {
        ensureHeld: async (_distro, options) => {
          if (await options?.requireRunning?.()) {
            started.push('holder')
          }
          throw new Error('no holder record in this test')
        },
        adoptHolders: async () => [],
        release: async () => 'exited',
        releaseAll: async () => [],
        holderState: async () => 'exited'
      }
      const spawns = wslConnectDeploySpawns(
        distro,
        gated,
        { holder },
        { requireRunning: async () => true }
      )
      try {
        const run = {
          holder: () => spawns.options.holder!.ensureHeld(distro),
          'listener dial': () => gated.exec('bridge')
        }[entry]
        await expect(run()).rejects.toBeInstanceOf(WslDistroConfirmedStoppedError)
        expect(started).toEqual([])
        expect(channels).toEqual([])
      } finally {
        spawns.dispose()
        fence.dispose()
      }
    }
  )

  it("proves the distro runs after the caller's own holder re-check, right before the spawn", async () => {
    reset([])
    const distro = 'HolderProofLast'
    const started: string[] = []
    const holder: WslDistroHolder = {
      ensureHeld: async (_distro, options) => {
        if (await options?.requireRunning?.()) {
          started.push('holder')
        }
        throw new Error('no holder record in this test')
      },
      adoptHolders: async () => [],
      release: async () => 'exited',
      releaseAll: async () => [],
      holderState: async () => 'exited'
    }
    const { gated, fence } = gatedDials(distro)
    const spawns = wslConnectDeploySpawns(
      distro,
      gated,
      { holder },
      { requireRunning: async () => true }
    )
    try {
      // `wsl --terminate` lands while the caller's own re-check runs.
      const callerCheck = async (): Promise<boolean> => {
        reads.fresh = 'stopped'
        return true
      }
      await expect(
        spawns.options.holder!.ensureHeld(distro, { requireRunning: callerCheck })
      ).rejects.toBeInstanceOf(WslDistroConfirmedStoppedError)
      expect(started).toEqual([])
    } finally {
      spawns.dispose()
      fence.dispose()
    }
  })

  it("treats an adopted holder's exit as an unproven stop, noted once", async () => {
    reset(['running', 'running'])
    vi.useFakeTimers()
    const fence = openWslConnectStopFence('AdoptedHolderDistro')
    try {
      fence.watchAdoptedHolder(async () => 'exited')
      await vi.advanceTimersByTimeAsync(ADOPTED_HOLDER_POLL_MS)
      expect(() => fence.assertNotStopped()).not.toThrow()
      expect(() => fence.assertMaySpawn()).toThrow(WslDistroUnverifiableConnectError)
      await fence.proveRunning()
      // Still exited on the next poll: no second note, so spawns pass.
      await vi.advanceTimersByTimeAsync(ADOPTED_HOLDER_POLL_MS)
      expect(() => fence.assertMaySpawn()).not.toThrow()
    } finally {
      fence.dispose()
      vi.useRealTimers()
    }
  })

  it('refuses no-boot work once a list read past a stop note omits the distro', async () => {
    reset(['stopped'])
    const fence = openWslConnectStopFence('TerminatedDistro')
    holdBackgroundStopFence('TerminatedDistro', fence)
    try {
      noteWslDistroMayHaveStopped('TerminatedDistro')
      await expect(fence.proveRunning()).rejects.toBeInstanceOf(WslDistroConfirmedStoppedError)
      expect(() => fence.assertNotStopped()).toThrow(WslDistroNotRunningError)
    } finally {
      fence.dispose()
    }
  })

  it('is proven past by a fenceless read, though not inside a user act on the distro', async () => {
    reset(['stopped'])
    const { gated, fence } = gatedDials('UserActDistro')
    ;(await gated.exec('bridge')).emit('exit', 1, null)
    fence.dispose()
    // A user act may start the distro anyway: no list read.
    await runAsWslUserAct('UserActDistro', () => assertRunningPastUnaskedDeaths('UserActDistro'))
    expect(reads.startedAfter).toEqual([])
    // Background work outside it reads first, and the list proves the stop.
    await expect(assertRunningPastUnaskedDeaths('UserActDistro')).rejects.toBeInstanceOf(
      WslDistroConfirmedStoppedError
    )
    expect(reads.startedAfter).toHaveLength(1)
  })

  it('bypasses the failure backoff only on its first unverifiable confirm', async () => {
    reset(['unverifiable', 'unverifiable', 'unverifiable'])
    const { gated, fence } = gatedDials('MuteDistro')
    try {
      ;(await gated.exec('bridge')).emit('exit', 1, null)
      for (let dial = 0; dial < 2; dial += 1) {
        await expect(gated.exec('bridge')).rejects.toBeInstanceOf(WslDistroUnverifiableConnectError)
      }
      // Each dial against a mute WSL would otherwise force one more list probe past the backoff.
      expect(reads.retries).toEqual([true, false])
      // A newer death earns its own bypass.
      noteBackgroundSpawnDiedUnasked('MuteDistro')
      await expect(gated.exec('bridge')).rejects.toBeInstanceOf(WslDistroUnverifiableConnectError)
      expect(reads.retries).toEqual([true, false, true])
    } finally {
      fence.dispose()
    }
  })

  it('is recorded during a user connect, which only exempts the check', async () => {
    reset(['stopped'])
    const { gated, channels, fence } = gatedDials('ExemptDistro')
    const userConnect = noteUserConnectRunning('ExemptDistro')
    try {
      ;(await gated.exec('bridge')).emit('exit', 1, null)
      await gated.exec('bridge')
      userConnect()
      await expect(gated.exec('bridge')).rejects.toBeInstanceOf(WslDistroNotRunningError)
      expect(channels).toHaveLength(2)
    } finally {
      userConnect()
      fence.dispose()
    }
  })

  it('keeps a death newer than the one a running read cleared', async () => {
    reset(['running', 'running', 'stopped'])
    const { fence } = gatedDials('NewerDistro')
    const read = Promise.withResolvers<void>()
    reads.hold = read.promise
    try {
      noteBackgroundSpawnDiedUnasked('NewerDistro')
      const first = assertBackgroundStillRunning('NewerDistro')
      const second = assertBackgroundStillRunning('NewerDistro')
      await vi.waitFor(() => expect(reads.startedAfter).toHaveLength(1))
      // Another wsl.exe dies while the first death's read is in flight.
      noteBackgroundSpawnDiedUnasked('NewerDistro')
      read.resolve()
      // Both waiters wait for the newer death's own read, which finds the distro stopped.
      await expect(first).rejects.toBeInstanceOf(WslDistroNotRunningError)
      await expect(second).rejects.toBeInstanceOf(WslDistroNotRunningError)
      expect(reads.startedAfter).toHaveLength(3)
    } finally {
      fence.dispose()
    }
  })
})

describe("a terminate-killed dial through the listener's teardown", () => {
  function guestChannel(): RemoteCommandChannel & { closes: number } {
    const channel = Object.assign(
      new Duplex({
        read() {},
        write(_chunk, _encoding, done) {
          done()
        }
      }),
      { stdin: new PassThrough(), stderr: new PassThrough(), closes: 0, close: () => {} }
    )
    channel.close = () => {
      channel.closes += 1
    }
    return channel
  }

  async function bridged(distro: string) {
    const guest = guestChannel()
    const transport: OrcadHostTransport = {
      exec: async () => guest,
      writeFile: async () => {},
      uploadDirectory: async () => {},
      usesSystemSshTransport: () => false,
      getConnectGeneration: () => 0,
      getTarget: () => ({ kind: 'wsl', id: `wsl:${distro}`, distro, label: distro })
    }
    const fence = openWslConnectStopFence(distro)
    holdBackgroundStopFence(distro, fence)
    const gated = gateTransportOnBackgroundStops(transport, distro)
    const forward = await listenOrcadStdioBridge(
      {
        id: distro,
        connectionId: distro,
        localHost: '127.0.0.1',
        localPort: 0,
        remoteHost: '127.0.0.1',
        remotePort: 1
      },
      async () => ({ channel: await gated.exec('bridge'), mode: 'raw' })
    )
    const client = connect(forward.entry.localPort, '127.0.0.1')
    client.on('error', () => {})
    client.resume()
    await vi.waitFor(() => expect(guest.listenerCount('end')).toBeGreaterThan(0))
    guest.push(`${ORCAD_STDIO_BRIDGE_READY}\n`)
    return { guest, client, fence, forward }
  }

  it('still counts when the guest output ends and the desktop closes before the exit', async () => {
    reset(['stopped'])
    const { guest, client, fence, forward } = await bridged('TeardownDistro')
    try {
      // The terminate ends the guest's output: the listener ends the socket, the client closes,
      // and the listener closes the channel, all before wsl.exe's exit arrives.
      guest.push(null)
      await once(client, 'close')
      await vi.waitFor(() => expect(guest.closes).toBeGreaterThan(0))
      guest.emit('exit', 1, null)
      await expect(assertBackgroundStillRunning('TeardownDistro')).rejects.toBeInstanceOf(
        WslDistroNotRunningError
      )
    } finally {
      fence.dispose()
      await forward.close()
    }
  })

  it('does not count when the desktop hung up first', async () => {
    reset([])
    const { guest, client, fence, forward } = await bridged('HangUpDistro')
    try {
      client.destroy()
      await vi.waitFor(() => expect(guest.closes).toBeGreaterThan(0))
      guest.push(null)
      guest.emit('exit', null, 'SIGTERM')
      await assertBackgroundStillRunning('HangUpDistro')
      expect(reads.startedAfter).toEqual([])
    } finally {
      fence.dispose()
      await forward.close()
    }
  })

  it('does not count when the desktop disposed the listener first', async () => {
    reset([])
    const { guest, fence, forward } = await bridged('DisposeDistro')
    try {
      // The connection's dispose closes the listener, which closes each dial it carries.
      await forward.close()
      expect(guest.closes).toBeGreaterThan(0)
      guest.push(null)
      guest.emit('exit', null, 'SIGTERM')
      await assertBackgroundStillRunning('DisposeDistro')
      expect(reads.startedAfter).toEqual([])
    } finally {
      fence.dispose()
    }
  })
})
