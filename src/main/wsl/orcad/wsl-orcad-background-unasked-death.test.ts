// Which wsl.exe exits count as a possible terminate, and how the running read after one answers.
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'

const reads = vi.hoisted(
  (): {
    states: ('running' | 'stopped' | 'unverifiable')[]
    startedAfter: (number | undefined)[]
    sleptUntil: number[]
  } => ({ states: [], startedAfter: [], sleptUntil: [] })
)

// The running list and the confirm-window sleep are faked: no wsl.exe, no wall-clock wait.
vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async (_distro: string, options: { startedAfter?: number } = {}) => {
    reads.startedAfter.push(options.startedAfter)
    return reads.states.shift() ?? 'unverifiable'
  }
}))
vi.mock('../discovery/wsl-distro-stop-window', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sleepUntilPerformanceTime: async (at: number) => {
    reads.sleptUntil.push(at)
  }
}))

import { WSL_STOP_CONFIRM_MS } from '../discovery/wsl-background-distro-gate'
import { confirmWslDistroRunsPastDeath } from './wsl-orcad-background-death-check'
import {
  gateTransportOnBackgroundStops,
  holdBackgroundStopFence
} from './wsl-orcad-background-stop-fences'
import { openWslConnectStopFence } from './wsl-orcad-connect-stop-fence'
import { WslDistroNotRunningError } from './wsl-orcad-connection-errors'

function reset(states: ('running' | 'stopped' | 'unverifiable')[]): void {
  reads.states = [...states]
  reads.startedAfter.length = 0
  reads.sleptUntil.length = 0
}

describe('the running read after an unasked wsl.exe death', () => {
  it('answers stopped from a first list that no longer names the distro', async () => {
    reset(['stopped'])
    expect(await confirmWslDistroRunsPastDeath('Ubuntu', 100)).toBe('stopped')
    expect(reads.startedAfter).toEqual([100])
    expect(reads.sleptUntil).toEqual([])
  })

  it('takes a list naming it as running only past the confirm window', async () => {
    // WSL lists a distro until its terminate is done: the first "running" proves nothing.
    reset(['running', 'stopped'])
    expect(await confirmWslDistroRunsPastDeath('Ubuntu', 100)).toBe('stopped')
    reset(['running', 'running'])
    expect(await confirmWslDistroRunsPastDeath('Ubuntu', 100)).toBe('running')
    expect(reads.sleptUntil).toEqual([100 + WSL_STOP_CONFIRM_MS])
    expect(reads.startedAfter).toEqual([100, 100 + WSL_STOP_CONFIRM_MS])
  })
})

describe("a background dial's exit", () => {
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
      await expect(gated.exec('bridge')).rejects.toBeInstanceOf(WslDistroNotRunningError)
      await gated.exec('bridge')
      expect(channels).toHaveLength(2)
    } finally {
      fence.dispose()
    }
  })
})
