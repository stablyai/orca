// A no-boot reconnect waiting for its relaunched topod's readiness when the distro stops must fail
// at once, so the user connect queued behind it runs its own deploy instead of waiting out the
// startup deadline (minutes) with it.
import { spawn as spawnChild } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PipedProcessSpawner } from '@topo/process-host/process-spec'
import type * as ExecModule from '../../ssh/remote-exec/remote-exec-command'
import { launchTopodAndAwaitReadiness } from '../../managed-server/install/topod-remote-runtime-control'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { noteWslDistroMayHaveStopped } from '../discovery/wsl-background-distro-gate'
import { WslDistroNotRunningError } from './wsl-topod-connection-errors'
import { WslTopodConnectionManager } from './wsl-topod-connection'
import { createWslTopodHostTransport } from './wsl-topod-host-transport'
import type { WslTopodDeployOptions, WslTopodLaunch } from './wsl-topod-launch-contract'

vi.mock('../../ssh/remote-exec/remote-exec-command', async (original) => {
  const actual = await original<typeof ExecModule>()
  return {
    ...actual,
    execCommand: async (
      conn: Parameters<typeof actual.execCommand>[0],
      command: string,
      options: Parameters<typeof actual.execCommand>[2]
    ) =>
      command.includes('TOPOD_LAUNCH_SPAWNED')
        ? // The relaunch spawned topod; it never gets far enough to answer readiness.
          'TOPOD_LAUNCH_SPAWNED\n4242\n'
        : command.includes('topod_readiness_polls')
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
    const { spawn, spawns } = localWsl()
    const deploys: ('no-boot' | 'user')[] = []
    let stopped = false
    let pausesAfterStop = 0
    const deployAndLaunch = async (
      _distro: string,
      options: WslTopodDeployOptions
    ): Promise<WslTopodLaunch> => {
      if (!options.requireRunning) {
        deploys.push('user')
        // The user's own deploy may boot the distro; it fails here so the test needs no bridge.
        throw new Error('user deploy ran')
      }
      deploys.push('no-boot')
      const target = { kind: 'wsl', id: `wsl:${distro}`, distro, label: distro } as const
      await launchTopodAndAwaitReadiness(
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
          remoteInstallDir: '/home/u/.topo-remote/topod-0.1.0+aa01',
          nodePath: '/usr/bin/node',
          fullVersion: '0.1.0+aa01',
          userDataDir: '/home/u/.topo',
          bindHost: '127.0.0.1',
          port: 7777,
          activationRoot: '/home/u/.topo-remote/.topod-activation-transaction'
        }
      )
      throw new Error('readiness answered')
    }
    const manager = new WslTopodConnectionManager({
      deployAndLaunch,
      createTransport: (target) =>
        createWslTopodHostTransport({ target, spawn, user: null, commandLoops: false })
    })

    const reconnect = manager.ensure(distro, { requireRunning: running })
    // The readiness wait is retrying failed reads.
    await vi.waitFor(() => expect(spawns()).toBeGreaterThanOrEqual(3), { timeout: 5_000 })
    const user = manager.ensure(distro)
    // `wsl --terminate`: the no-boot connect's fence refuses every later command.
    noteWslDistroMayHaveStopped(distro)
    stopped = true
    const spawnsAtStop = spawns()
    await expect(reconnect).rejects.toBeInstanceOf(WslDistroNotRunningError)
    // E9: the refused reconnect starts no wsl.exe after the stop.
    expect(spawns()).toBe(spawnsAtStop)
    await expect(user).rejects.toThrow('user deploy ran')
    expect(deploys).toEqual(['no-boot', 'user'])
  })
})
