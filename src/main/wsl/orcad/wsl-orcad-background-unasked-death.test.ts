// Which wsl.exe exits count as a possible terminate, and how the running read after one answers.
import { spawn as spawnChild } from 'node:child_process'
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

import { listenOrcadStdioBridge } from '../../managed-server/lifecycle/stdio-bridge/orcad-stdio-bridge-listener'
import { ORCAD_STDIO_BRIDGE_READY } from '../../managed-server/lifecycle/stdio-bridge/orcad-stdio-bridge-script'
import {
  noteWslDistroMayHaveStopped,
  WSL_STOP_CONFIRM_MS
} from '../discovery/wsl-background-distro-gate'
import { confirmWslDistroRunsPastDeath } from './wsl-orcad-background-death-check'
import {
  _resetWslBackgroundStopFencesForTests,
  assertBackgroundStillRunning,
  gateTransportOnBackgroundStops,
  holdBackgroundStopFence,
  noteBackgroundSpawnDiedUnasked
} from './wsl-orcad-background-stop-fences'
import {
  openWslConnectStopFence,
  wslConnectDeploySpawns
} from './connection/wsl-orcad-connect-stop-fence'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { createWslOrcadHostTransport } from './wsl-orcad-host-transport'
import {
  WslDistroConfirmedStoppedError,
  WslDistroNotRunningError,
  WslDistroStoppedInSetUpError,
  WslDistroUnverifiableConnectError,
  WslOrcadConnectionSupersededError
} from './connection/wsl-orcad-connection-errors'
import { endWithWslSetUp } from './wsl-orcad-set-up-stop-fence'
import { WslOrcadConnectionManager } from './connection/wsl-orcad-connection'
import { serverLaunch } from '../host-lifecycle/connecting/wsl-host-replaced-distro.test-support'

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
})

/** A real transport whose wsl.exe is a no-op, and a holder that can first join a background ensure. */
function setUpHost(distro: string, joinedRefusals: Error[] = []) {
  const spawned = { count: 0 }
  const transport = createWslOrcadHostTransport({
    target: { kind: 'wsl', id: `wsl:${distro}`, distro, label: distro },
    spawn: () => {
      spawned.count += 1
      return spawnChild(process.execPath, ['-e', ''], { stdio: 'pipe' })
    },
    user: null,
    commandLoops: false
  })
  const holder: WslDistroHolder = {
    ensureHeld: async (_distro, options) => {
      const refusal = joinedRefusals.shift()
      if (refusal) {
        throw refusal
      }
      await options?.requireRunning?.()
      return {
        outcome: 'unverifiable',
        record: { version: 1, distro, pid: 1, startedAtMs: 0, creationTimeMs: null }
      }
    },
    adoptHolders: async () => [],
    release: async () => 'exited',
    releaseAll: async () => [],
    holderState: async () => 'unverifiable'
  }
  return { transport, holder, spawned, run: () => execCommand(transport, 'true') }
}

// Any wsl.exe after a terminate would start the distro the user just stopped.
it('ends a clicked set-up at the first stop after its distro ran, clean-up included', async () => {
  reset([])
  const distro = 'SetUpDistro'
  // The user's click must not end on what a background ensure was refused for.
  const { transport, holder, spawned, run } = setUpHost(distro, [
    new WslDistroUnverifiableConnectError(distro),
    new WslDistroNotRunningError(distro)
  ])
  const spawns = wslConnectDeploySpawns(distro, transport, { holder }, { endOnStop: true })
  try {
    // A cold start: no list names it yet.
    reads.fresh = 'stopped'
    await run()
    reads.fresh = 'running'
    await spawns.options.holder!.ensureHeld(distro)
    noteWslDistroMayHaveStopped('OtherDistro', { seen: true })
    await run()
    reads.fresh = 'unverifiable'
    await run()
    expect(spawned.count).toBe(3)

    // A list begun before the set-up started the distro lands only now.
    reads.fresh = 'running'
    reads.states = ['running', 'running', 'running', 'running']
    noteWslDistroMayHaveStopped(distro, { seen: true })
    await run()
    expect(spawned.count).toBe(4)

    // Terminated: its holder exits first, while WSL still lists the distro.
    reads.states = ['running', 'stopped']
    noteWslDistroMayHaveStopped(distro)
    // A download spawns nothing for minutes, so the stop itself has to end it.
    await vi.waitFor(() => expect(spawns.options.signal?.aborted).toBe(true))
    await expect(run()).rejects.toBeInstanceOf(WslDistroStoppedInSetUpError)
    // Started again elsewhere: the set-up has still ended.
    await expect(run()).rejects.toBeInstanceOf(WslDistroStoppedInSetUpError)
    expect(spawned.count).toBe(4)
    expect(await spawns.explain!(new Error('download failed'))).toBeInstanceOf(
      WslDistroStoppedInSetUpError
    )
  } finally {
    spawns.dispose()
    transport.dispose()
  }
})

// The default user's name and a pairing repair are read by a wsl.exe of their own.
it("ends a clicked set-up's other transports too, also for a stop right behind its first command", async () => {
  reset(['running', 'stopped'])
  const distro = 'SetUpDistro'
  const { transport, holder, spawned, run } = setUpHost(distro)
  const other = setUpHost(distro)
  const spawns = wslConnectDeploySpawns(distro, transport, { holder }, { endOnStop: true })
  try {
    await run()
    // Its loop dies before the holder is asked for, while WSL still lists the distro.
    noteWslDistroMayHaveStopped(distro)
    const answeredAt = performance.now()
    const held = spawns.options.holder!.ensureHeld(distro)
    endWithWslSetUp(distro, other.transport)
    await expect(other.run()).rejects.toBeInstanceOf(WslDistroStoppedInSetUpError)
    await expect(held).rejects.toBeInstanceOf(WslDistroStoppedInSetUpError)
    expect([spawned.count, other.spawned.count]).toEqual([1, 0])
    // A list from the cold start still omits the distro and proves no stop.
    expect(Math.min(...reads.startedAfter.map(Number))).toBeGreaterThanOrEqual(answeredAt)
  } finally {
    spawns.dispose()
    transport.dispose()
    other.transport.dispose()
  }
})

it.each([
  ['during the pairing check never reads as ready', false, 'distro-stopped'],
  ['after a Disconnect reads as closed', true, 'closed']
])('a stop of a clicked set-up %s', async (_name, disconnect, last) => {
  reset([])
  const { transport, holder, run } = setUpHost('Ubuntu')
  const states: string[] = []
  const manager: WslOrcadConnectionManager = new WslOrcadConnectionManager({
    holder,
    createTransport: () => transport,
    deployAndLaunch: async (distro, options) => {
      await run()
      await options.holder!.ensureHeld(distro)
      if (disconnect) {
        await manager.close(distro)
        reads.fresh = 'stopped'
        await run()
      }
      return serverLaunch('fresh')
    },
    listen: async (_transport, { localPort }) => ({
      entry: {
        id: 'f',
        connectionId: 'wsl:ubuntu',
        localPort: localPort ?? 1,
        remoteHost: '',
        remotePort: 1
      },
      close: async () => {},
      dispose: () => {}
    }),
    verifyIdentity: async () => {
      reads.fresh = 'stopped'
      return { verdict: 'unreachable', detail: 'closed' }
    },
    onChange: (_distro, _connection, status) => states.push(status.state)
  })
  try {
    await expect(manager.ensure('Ubuntu', { endOnStop: true })).rejects.toBeInstanceOf(
      disconnect ? WslOrcadConnectionSupersededError : WslDistroStoppedInSetUpError
    )
    expect(states).toEqual(['connecting', last])
  } finally {
    transport.dispose()
  }
})
