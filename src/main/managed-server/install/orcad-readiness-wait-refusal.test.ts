// A readiness wait ends at once on a refused transport and keeps retrying ordinary read failures.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ExecModule from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { OrcadHostTransport } from './orcad-host-transport'
import { launchOrcadAndAwaitReadiness } from './orcad-remote-runtime-control'

const host = vi.hoisted((): { readinessFailure: Error; reads: number } => ({
  readinessFailure: new Error('unset'),
  reads: 0
}))
vi.mock('../../ssh/remote-exec/remote-exec-command', async (original) => ({
  ...(await original<typeof ExecModule>()),
  execCommand: async (_conn: unknown, command: string) => {
    if (command.includes('nohup')) {
      return 'ORCAD_LAUNCH_SPAWNED\n4242\n'
    }
    host.reads++
    throw host.readinessFailure
  }
}))

/** What a WSL no-boot connect's transport throws once its distro stopped: it starts nothing more. */
class TransportRefusedError extends Error {
  readonly transportRefused = true
}

const START = 1_000_000
let now = START

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  now = START
  vi.setSystemTime(now)
  host.reads = 0
})
afterEach(() => {
  vi.useRealTimers()
})

function launch(sleeps: number[]): ReturnType<typeof launchOrcadAndAwaitReadiness> {
  return launchOrcadAndAwaitReadiness(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked execCommand answers every command.
      conn: {} as OrcadHostTransport,
      host: getRemoteHostPlatform('linux-x64'),
      readinessTimeoutMs: 180_000,
      // The wait's clock moves only when it sleeps.
      sleep: async (ms) => {
        sleeps.push(ms)
        now += ms
        vi.setSystemTime(now)
      }
    },
    {
      remoteInstallDir: '/home/u/.orca-remote/orcad-0.1.0+aa01',
      nodePath: '/usr/bin/node',
      fullVersion: '0.1.0+aa01',
      userDataDir: '/home/u/.orca',
      bindHost: '127.0.0.1',
      port: 7777,
      activationRoot: '/home/u/.orca-remote/.orcad-activation-transaction'
    }
  )
}

describe('orcad readiness wait after a launch', () => {
  it('ends on the first refused read instead of retrying until the startup deadline', async () => {
    const refused = new TransportRefusedError('The WSL distro d isn’t running.')
    host.readinessFailure = refused
    const sleeps: number[] = []
    await expect(launch(sleeps)).rejects.toBe(refused)
    expect(host.reads).toBe(1)
    expect(sleeps).toEqual([])
  })

  it('keeps retrying an ordinary failed read until the deadline', async () => {
    const dropped = new Error('The read was interrupted.')
    host.readinessFailure = dropped
    const sleeps: number[] = []
    await expect(launch(sleeps)).rejects.toBe(dropped)
    expect(host.reads).toBeGreaterThan(100)
    expect(now - START).toBeGreaterThanOrEqual(180_000)
  })
})
