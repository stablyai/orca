// A no-boot reconnect waiting on a held install lock when the distro stops must fail at once, so a
// later user connect (queued behind it) runs its own deploy instead of hanging with it.
import { spawn as spawnChild } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import type * as DistroCatalog from '../discovery/distro-catalog'
import { acquireInstallLock } from '../../managed-server/install/remote-install-lock'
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

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe
const running = async (): Promise<boolean> => true
const dirs: string[] = []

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

/** A slot whose install lock another install holds (its .install-complete is missing). */
function heldLockSlot(): string {
  const slot = mkdtempSync(join(tmpdir(), 'wsl-lock-wait-'))
  dirs.push(slot)
  mkdirSync(join(slot, '.install-lock'))
  return slot
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describeOnPosix('a no-boot reconnect waiting on the install lock when the distro stops', () => {
  it('fails at once, and the user connect queued behind it runs its own deploy', async () => {
    const distro = 'LockWaitStop'
    wsl.listed = [distro]
    const slot = heldLockSlot()
    const { spawn, spawns } = localWsl()
    const deploys: ('no-boot' | 'user')[] = []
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
      await acquireInstallLock(
        options.createTransport!(target),
        slot,
        getRemoteHostPlatform('linux-x64')
      )
      throw new Error('the held lock was acquired')
    }
    const manager = new WslOrcadConnectionManager({
      deployAndLaunch,
      createTransport: (target) =>
        createWslOrcadHostTransport({ target, spawn, user: null, commandLoops: false })
    })

    const reconnect = manager.ensure(distro, { requireRunning: running })
    // The lock wait is polling the held lock.
    await vi.waitFor(() => expect(spawns()).toBeGreaterThanOrEqual(4), { timeout: 5_000 })
    const user = manager.ensure(distro)
    // `wsl --terminate`: the no-boot connect's fence refuses every later command.
    noteWslDistroMayHaveStopped(distro)
    wsl.listed = []
    const spawnsAtStop = spawns()
    await expect(reconnect).rejects.toBeInstanceOf(WslDistroNotRunningError)
    // E9: the refused reconnect starts no wsl.exe after the stop.
    expect(spawns()).toBe(spawnsAtStop)
    await expect(user).rejects.toThrow('user deploy ran')
    expect(deploys).toEqual(['no-boot', 'user'])
  })
})
