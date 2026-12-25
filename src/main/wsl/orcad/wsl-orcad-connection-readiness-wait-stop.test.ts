// A no-boot reconnect waiting for its relaunched orcad's readiness when the distro stops must fail
// at once, so the user connect queued behind it runs its own deploy instead of waiting out the
// startup deadline (minutes) with it.
import { spawn as spawnChild } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import type * as DistroCatalog from '../discovery/distro-catalog'
import type * as ExecModule from '../../ssh/remote-exec/remote-exec-command'
import { launchOrcadAndAwaitReadiness } from '../../managed-server/install/orcad-remote-runtime-control'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { noteWslDistroMayHaveStopped } from '../discovery/wsl-background-distro-gate'
import { WslDistroNotRunningError } from './wsl-orcad-connection-errors'
import { WslOrcadConnectionManager } from './wsl-orcad-connection'
import { createWslOrcadHostTransport } from './wsl-orcad-host-transport'
import type { WslOrcadDeployOptions, WslOrcadLaunch } from './wsl-orcad-launch-contract'

const wsl = vi.hoisted((): { listed: string[] } => ({ listed: [] }))

// Only `wsl -l --running` is faked: each background wsl.exe first reads it.
vi.mock('../discovery/distro-catalog', async (importOriginal) => {
  const { resolveRunningWslDistros } = await import('../discovery/wsl-running-distro-cache')
  return {
    ...(await importOriginal<typeof DistroCatalog>()),
    listRunningWslDistrosAsync: (
      options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
    ) => resolveRunningWslDistros(async () => [...wsl.listed], options)
  }
})

vi.mock('../../ssh/remote-exec/remote-exec-command', async (original) => {
  const actual = await original<typeof ExecModule>()
  return {
    ...actual,
    execCommand: async (
      conn: Parameters<typeof actual.execCommand>[0],
      command: string,
      options: Parameters<typeof actual.execCommand>[2]
    ) =>
      command.includes('ORCAD_LAUNCH_SPAWNED')
        ? // The relaunch spawned orcad; it never gets far enough to answer readiness.
          'ORCAD_LAUNCH_SPAWNED\n4242\n'
        : command.includes('orcad_readiness_polls')
          ? // Each readiness read reaches the guest and fails, as on a distro going down.
            actual.execCommand(conn, 'exit 3', options)
          : actual.execCommand(conn, command, options)
  }
})

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe
const running = async (): Promise<boolean> => true

afterEach(() => {
  vi.restoreAllMocks()
})

/** wsl.exe stand-in: the guest argv runs under the local sh. */
function localWsl() {
  let count = 0
  const spawn: PipedProcessSpawner = (spec) => {
    count += 1
    const args = [...(spec.args ?? [])]
    const guest = args.slice(args.indexOf('--exec') + 1)
    return spawnChild(guest[0], guest.slice(1), { stdio: 'pipe' })
  }
  return { spawn, spawns: () => count }
}

describeOnPosix('a no-boot reconnect waiting for readiness when the distro stops', () => {
  it('fails at once, and the user connect queued behind it runs its own deploy', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const distro = 'ReadinessWaitStop'
    wsl.listed = [distro]
    const { spawn, spawns } = localWsl()
    const deploys: ('no-boot' | 'user')[] = []
    let stopped = false
    let pausesAfterStop = 0
    const deployAndLaunch = async (
      _distro: string,
      options: WslOrcadDeployOptions
    ): Promise<WslOrcadLaunch> => {
      if (!options.requireRunning) {
        deploys.push('user')
        // The user's own deploy may boot the distro; it fails here so the test needs no bridge.
        throw new Error('user deploy ran')
      }
      deploys.push('no-boot')
      const target = { kind: 'wsl', id: `wsl:${distro}`, distro, label: distro } as const
      await launchOrcadAndAwaitReadiness(
        {
          conn: options.createTransport!(target),
          host: getRemoteHostPlatform('linux-x64'),
          // Far past the test's own timeout: only an early end can settle this wait.
          readinessTimeoutMs: 3_600_000,
          // No clock: a pause just yields. A read already running at the stop may fail and retry
          // once; more retries mean the wait kept polling a transport that refuses every command.
          sleep: async () => {
            if (stopped && ++pausesAfterStop > 1) {
              throw new Error('the readiness wait retried a refused transport')
            }
            await new Promise((resolve) => setImmediate(resolve))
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
      throw new Error('readiness answered')
    }
    const manager = new WslOrcadConnectionManager({
      deployAndLaunch,
      createTransport: (target) =>
        createWslOrcadHostTransport({ target, spawn, user: null, commandLoops: false })
    })

    const reconnect = manager.ensure(distro, { requireRunning: running })
    // The readiness wait is retrying failed reads.
    await vi.waitFor(() => expect(spawns()).toBeGreaterThanOrEqual(3), { timeout: 5_000 })
    const user = manager.ensure(distro)
    // `wsl --terminate`: the no-boot connect's fence refuses every later command.
    noteWslDistroMayHaveStopped(distro)
    wsl.listed = []
    stopped = true
    const spawnsAtStop = spawns()
    await expect(reconnect).rejects.toBeInstanceOf(WslDistroNotRunningError)
    // E9: the refused reconnect starts no wsl.exe after the stop.
    expect(spawns()).toBe(spawnsAtStop)
    await expect(user).rejects.toThrow('user deploy ran')
    expect(deploys).toEqual(['no-boot', 'user'])
  })
})
