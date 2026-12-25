import { chmod, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AGENT_HOOK_INSTALL_PLUGINS_METHOD } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import {
  WSL_HOOK_FS_METHODS,
  WSL_POLYTOKEN_ADMISSION_METHOD
} from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { isPlainRecord } from '#shared/validation/plain-record'
import { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'
import { forwardWslPolytokenProfile } from '../../pty/shell-startup/wsl-orca-env'
import { agentHookHostSettings } from '../installation/agent-hook-host-settings'
import { writeManagedScriptRemote } from '../installation/scripts/managed-script-write-remote'
import { localDiskSftp } from '../installation/remote/local-disk-sftp.test-fixture'
import { installRemoteManagedAgentHooks } from '../installation/remote-managed-hook-installers'
import { polytokenProfileFiles } from '../../polytoken/polytoken-profile-files'
import {
  installWslRelayGuestFromHome,
  maybeRerunWslRelayGuestInstall,
  type GuestInstallDeps
} from './wsl-hook-relay-guest-install'
import { prepareWslPolytokenLaunch } from './wsl-polytoken-launch'
import type { WslRelayDistroState } from './wsl-hook-relay-state'

it('forwards saved guest directories literally without exporting a Windows host profile', () => {
  const env = { WSLENV: 'KEEP/u:POLYTOKEN_CONFIG_PATH/p', POLYTOKEN_CONFIG_PATH: 'C:\\host' }
  forwardWslPolytokenProfile(env, {
    POLYTOKEN_CONFIG_PATH: '/home/u/profile a ',
    XDG_CONFIG_HOME: '/home/u/xdg'
  })
  expect(env).toEqual({
    WSLENV: 'KEEP/u:POLYTOKEN_CONFIG_PATH/u:XDG_CONFIG_HOME/u',
    POLYTOKEN_CONFIG_PATH: '/home/u/profile a ',
    XDG_CONFIG_HOME: '/home/u/xdg'
  })
  const inherited = { POLYTOKEN_CONFIG_PATH: 'C:\\host' }
  forwardWslPolytokenProfile(inherited, {})
  expect(inherited).not.toHaveProperty('WSLENV')
})

it.skipIf(process.platform === 'win32')(
  'keeps a cancelled publication inactive even if permission returns during cleanup',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'polytoken-permission-'))
    const script = join(dir, 'polytoken-hook.sh')
    const content = '#!/bin/sh\nexit 0\n'
    try {
      let allowed = true
      const sftp = localDiskSftp({
        onBeforeWrite: () => {
          allowed = false
        }
      })
      const unlink = sftp.unlink.bind(sftp)
      sftp.unlink = (path, callback) => {
        allowed = true
        unlink(path, callback)
      }
      expect(await writeManagedScriptRemote(sftp, script, content, () => allowed)).toBe(false)
      expect(allowed).toBe(true)
      await expect(stat(script)).rejects.toMatchObject({ code: 'ENOENT' })
      await writeManagedScriptRemote(sftp, script, content)
      await chmod(script, 0o644)
      const before = await stat(script)
      expect(await writeManagedScriptRemote(sftp, script, content, () => false)).toBe(false)
      expect((await stat(script)).mode & 0o7777).toBe(0o644)
      expect(await writeManagedScriptRemote(sftp, script, content)).toBe(true)
      const after = await stat(script)
      expect(after.mode & 0o7777).toBe(0o755)
      expect(after.ino).toBe(before.ino)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'retries cancelled setup for a joining launch and binds the saved profile, not current Settings',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'wsl-polytoken-'))
    let toHost: (data: Buffer) => void
    let toGuest: (data: Buffer) => void
    const mux = new SshChannelMultiplexer({
      onData: (cb) => {
        toHost = cb
      },
      onClose: () => {},
      write: (data) => queueMicrotask(() => toGuest(data))
    })
    const guest = new SshChannelMultiplexer({
      onData: (cb) => {
        toGuest = cb
      },
      onClose: () => {},
      write: (data) => queueMicrotask(() => toHost(data))
    })
    const state: WslRelayDistroState = {
      distro: 'test',
      phase: 'starting',
      launchKinds: new Set(),
      failures: 0,
      cooldownUntil: 0,
      mux
    }
    const current = join(home, 'current')
    const saved = join(home, 'saved')
    let permitted = true
    let joined: Promise<void> | undefined
    const deps: GuestInstallDeps = {
      managedHookSettings: () =>
        agentHookHostSettings(
          {
            agentStatusHooksEnabled: true,
            agentHookAdmission: {
              version: 3,
              phase: 'settled',
              selectedHookIds: permitted ? ['polytoken', 'claude'] : ['claude']
            },
            agentDefaultEnv: { polytoken: { POLYTOKEN_CONFIG_PATH: current } }
          },
          true
        ),
      installHooks: (_, root, options) =>
        installRemoteManagedAgentHooks(localDiskSftp(), root, options),
      installCodex: async () => null,
      pluginSources: () => ({}),
      warn: (message) => {
        throw new Error(message)
      }
    }
    guest.onRequest(WSL_HOOK_FS_METHODS.home, () => ({ ok: true, home, polytokenAdmission: 2 }))
    guest.onRequest('preflight.detectAgents', ({ polytokenConfigEnv }) => {
      if (!joined) {
        permitted = false
      }
      return {
        agents: ['polytoken'],
        polytokenConfigDir:
          isPlainRecord(polytokenConfigEnv) && polytokenConfigEnv.POLYTOKEN_CONFIG_PATH
      }
    })
    guest.onRequest(AGENT_HOOK_INSTALL_PLUGINS_METHOD, () => {
      if (!joined) {
        permitted = true
        joined = maybeRerunWslRelayGuestInstall(deps, state)
      }
      return {}
    })
    try {
      await installWslRelayGuestFromHome(deps, state, mux, 'test')
      await joined
      expect(await readFile(join(current, 'hooks.json'), 'utf8')).toContain(
        'orca-managed-polytoken-stop'
      )
      const identity = { paneKey: 'pane', launchToken: 'launch' }
      await prepareWslPolytokenLaunch(deps, state, {
        command: 'polytoken continue 0a78mj-stock',
        env: {
          POLYTOKEN_CONFIG_PATH: saved,
          ORCA_PANE_KEY: identity.paneKey,
          ORCA_AGENT_LAUNCH_TOKEN: identity.launchToken
        }
      })
      const admit = (dir: string) =>
        guest.request(WSL_POLYTOKEN_ADMISSION_METHOD, {
          ...identity,
          profile: polytokenProfileFiles(join(dir, 'hooks.json')).id
        })
      expect(await admit(current)).toBe(false)
      expect(await admit(saved)).toBe(true)
      permitted = false
      expect(await admit(saved)).toBe(false)
    } finally {
      guest.dispose()
      mux.dispose()
      await rm(home, { recursive: true, force: true })
    }
  }
)
