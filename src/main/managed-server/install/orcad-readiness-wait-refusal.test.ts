// A readiness wait ends at once on a refused transport and keeps retrying ordinary read failures.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ExecModule from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { OrcadHostTransport } from './orcad-host-transport'
import { launchOrcadAndAwaitReadiness } from './orcad-remote-runtime-control'
import { readyLine } from '../activation/orcad-activation-host-test-harness'

const host = vi.hoisted(
  (): {
    readinessFailure: Error
    reads: number
    launches: number
    /** Set: the launch reused this live orcad, readiness answers ready, and its metadata read throws this. */
    reused: { readyLine: string; metadataFailure: Error } | null
    metadataReads: number
  } => ({
    readinessFailure: new Error('unset'),
    reads: 0,
    launches: 0,
    reused: null,
    metadataReads: 0
  })
)
vi.mock('../../ssh/remote-exec/remote-exec-command', async (original) => ({
  ...(await original<typeof ExecModule>()),
  execCommand: async (
    _conn: unknown,
    command: string,
    options?: { beforeDispatch?: () => void }
  ) => {
    options?.beforeDispatch?.()
    if (command.includes('nohup')) {
      host.launches++
      return host.reused ? 'ORCAD_LAUNCH_REUSED\n1\n' : 'ORCAD_LAUNCH_SPAWNED\n4242\n'
    }
    if (command.includes('orcad_readiness_polls')) {
      host.reads++
      if (host.reused) {
        return `${host.reused.readyLine}\n`
      }
      throw host.readinessFailure
    }
    // The reused orcad's runtime metadata, read to prove the ready line is its own.
    host.metadataReads++
    throw host.reused?.metadataFailure ?? new Error(`unexpected command: ${command.slice(0, 80)}`)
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
  host.launches = 0
  host.metadataReads = 0
  host.reused = null
})
afterEach(() => {
  vi.useRealTimers()
})

function launch(
  sleeps: number[],
  options?: {
    orcadLaunchEnv: OrcadHostTransport['orcadLaunchEnv']
    beforeLaunchDispatch: () => void
  }
): ReturnType<typeof launchOrcadAndAwaitReadiness> {
  return launchOrcadAndAwaitReadiness(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked execCommand answers every command.
      conn: { orcadLaunchEnv: options?.orcadLaunchEnv } as OrcadHostTransport,
      beforeLaunchDispatch: options?.beforeLaunchDispatch,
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
  it('does not launch if the connection changes during launch environment setup', async () => {
    const disconnected = new Error('Disconnected while preparing to launch.')
    host.readinessFailure = new TransportRefusedError('The WSL distro d isn’t running.')
    let disconnectedDuringSetup = false
    await expect(
      launch([], {
        orcadLaunchEnv: async () => {
          disconnectedDuringSetup = true
          return []
        },
        beforeLaunchDispatch: () => {
          if (disconnectedDuringSetup) {
            throw disconnected
          }
        }
      })
    ).rejects.toBe(disconnected)
    expect(host.launches).toBe(0)
  })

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

  it('ends when the reused orcad’s metadata read is refused instead of retrying it', async () => {
    const refused = new TransportRefusedError('The WSL distro d isn’t running.')
    host.reused = { readyLine: readyLine('0.1.0+aa01'), metadataFailure: refused }
    const sleeps: number[] = []
    await expect(launch(sleeps)).rejects.toBe(refused)
    expect(host.reads).toBe(1)
    expect(host.metadataReads).toBe(1)
    expect(sleeps).toEqual([])
  })
})
