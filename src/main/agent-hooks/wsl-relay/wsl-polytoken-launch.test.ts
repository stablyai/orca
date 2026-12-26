import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AGENT_HOOK_INSTALL_PLUGINS_METHOD } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import {
  WSL_HOOK_FS_METHODS,
  WSL_POLYTOKEN_ADMISSION_METHOD
} from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import {
  WSL_POLYTOKEN_CAPTURE,
  WSL_POLYTOKEN_POSIX_RESTORE
} from '#shared/shell/wsl/wsl-polytoken-profile'
import { isPlainRecord } from '#shared/validation/plain-record'
import { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'
import { forwardWslPolytokenProfile } from '../../pty/shell-startup/wsl-orca-env'
import { agentHookHostSettings } from '../installation/agent-hook-host-settings'
import { writeManagedScriptRemote } from '../installation/scripts/managed-script-write-remote'
import { localDiskSftp } from '../installation/remote/local-disk-sftp.test-fixture'
import { installRemoteManagedAgentHooks } from '../installation/remote-managed-hook-installers'
import { polytokenProfileFiles } from '../polytoken/polytoken-profile-files'
import {
  installWslRelayGuestFromHome,
  maybeRerunWslRelayGuestInstall,
  type GuestInstallDeps
} from './wsl-hook-relay-guest-install'
import { AgentHookServer } from '../server/agent-hook-server'
import { withPolytokenWslRelayLaunch } from '../../pty/host-env/polytoken-relay-launch'
import { guardWslPolytokenIngest, prepareWslPolytokenLaunch } from './wsl-polytoken-launch'
import type { WslRelayDistroState } from './wsl-hook-relay-state'

it.skipIf(process.platform === 'win32')(
  'restores only explicit guest paths after conflicting login exports',
  () => {
    const launch = (saved: Record<string, string>) => {
      const env: Record<string, string> = {
        WSLENV: 'KEEP/u:POLYTOKEN_CONFIG_PATH/p',
        POLYTOKEN_CONFIG_PATH: 'C:\\host'
      }
      forwardWslPolytokenProfile(env, saved)
      const guest = Object.fromEntries(
        env.WSLENV.split(':')
          .filter((entry) => entry.endsWith('/u'))
          .map((entry) => {
            const key = entry.slice(0, -2)
            return [key, env[key]]
          })
      )
      const command = [
        WSL_POLYTOKEN_CAPTURE,
        '_orca_save_polytoken_profile',
        'export POLYTOKEN_CONFIG_PATH=/login XDG_CONFIG_HOME=/login-xdg',
        WSL_POLYTOKEN_POSIX_RESTORE,
        'printf "%s|%s" "$POLYTOKEN_CONFIG_PATH" "$XDG_CONFIG_HOME"'
      ].join('\n')
      return execFileSync('/bin/sh', ['-uc', command], { env: guest, encoding: 'utf8' })
    }
    expect(launch({ POLYTOKEN_CONFIG_PATH: '/home/u/$USER a ' })).toBe(
      '/home/u/$USER a |/login-xdg'
    )
    expect(launch({ POLYTOKEN_CONFIG_PATH: '', XDG_CONFIG_HOME: '/saved' })).toBe('|/saved')
    expect(launch({ XDG_CONFIG_HOME: '/saved' })).toBe('/login|/saved')
  }
)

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
  'retries cancelled setup and binds the saved profile only for the lifetime of its launch',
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
      const server = new AgentHookServer()
      const identity = {
        paneKey: 'tab:11111111-1111-4111-8111-111111111111',
        launchToken: 'launch'
      }
      const prepare = (ptyId?: string, paneKey = identity.paneKey) =>
        prepareWslPolytokenLaunch(deps, state, {
          signal: server.beginRelayLaunch(paneKey, ptyId).signal,
          command: 'polytoken continue 0a78mj-stock',
          env: {
            POLYTOKEN_CONFIG_PATH: saved,
            ORCA_PANE_KEY: paneKey,
            ORCA_AGENT_LAUNCH_TOKEN: identity.launchToken
          }
        })
      const admit = (dir: string, launchToken = identity.launchToken, paneKey = identity.paneKey) =>
        guest.request(WSL_POLYTOKEN_ADMISSION_METHOD, {
          paneKey,
          launchToken,
          profile: polytokenProfileFiles(join(dir, 'hooks.json')).id
        })
      await prepare('pty-1')
      expect(await admit(current)).toBe(false)
      expect(await admit(saved)).toBe(true)
      server.retirePaneAuthority(identity.paneKey)
      expect(await admit(saved)).toBe(false)
      const delivered: unknown[] = []
      const ingest = guardWslPolytokenIngest(deps, state, (event) => delivered.push(event))
      ingest({ source: 'polytoken', ...identity, opensTurn: true }, 'test')
      expect(delivered).toEqual([])
      server.restorePaneAuthority(identity.paneKey)
      const pending = prepare('pty-2')
      server.retirePaneAuthority(identity.paneKey)
      await pending
      expect(await admit(saved)).toBe(false)
      server.restorePaneAuthority(identity.paneKey)
      expect(await admit(saved)).toBe(false)
      server.registerPaneKeyAlias('tab:0', identity.paneKey, 'pty-old', 1000, {
        authorityVerified: true
      })
      identity.launchToken = 'replacement'
      await prepare('pty-new')
      // Old PTY teardown before replacement registration must not abort the replacement launch.
      server.clearPaneKeyAliasesForPty('pty-old')
      server.clearPaneState(identity.paneKey, { forgetAgentExit: true })
      expect(await admit(saved)).toBe(true)
      expect(await admit(saved, 'launch')).toBe(false)
      server.clearPaneKeyAliasesForPty('pty-new')
      expect(await admit(saved)).toBe(false)
      const movedPane = 'tab-2:22222222-2222-4222-8222-222222222222'
      await prepare('pty-moved')
      server.transferPaneAuthority(identity.paneKey, movedPane, 'pty-moved', 1000, {
        authorityVerified: true
      })
      identity.launchToken = 'after-move'
      await prepare('pty-after-move', movedPane)
      // Incumbent stays live during provisional prep until the fresh process commits.
      expect(await admit(saved, 'replacement', identity.paneKey)).toBe(true)
      expect(await admit(saved, 'after-move', movedPane)).toBe(true)
      server.commitRelayLaunch(movedPane, 'pty-after-move')
      expect(await admit(saved, 'replacement', identity.paneKey)).toBe(false)
      expect(await admit(saved, 'after-move', movedPane)).toBe(true)
      // Source-less or mismatched-source Polytoken envelopes cannot bypass the launch guard.
      ingest(
        {
          paneKey: movedPane,
          launchToken: 'after-move',
          payload: { agentType: 'polytoken', state: 'working' }
        },
        'test'
      )
      expect(delivered).toEqual([])
      server.ingestRemote(
        {
          paneKey: movedPane,
          tabId: 'tab-2',
          worktreeId: 'wt-1',
          providerSessionOnly: true,
          providerSession: { key: 'session_id', id: '0a78mj-stock' },
          payload: { agentType: 'polytoken', state: 'idle' }
        },
        'test'
      )
      expect(server.getStatusSnapshotForPane(movedPane)).toEqual([])
      const launchEnv = {
        POLYTOKEN_CONFIG_PATH: saved,
        ORCA_PANE_KEY: movedPane,
        ORCA_AGENT_LAUNCH_TOKEN: 'failed-launch'
      }
      await withPolytokenWslRelayLaunch(
        {
          enabled: true,
          ptyId: '../unsafe',
          launchAgent: 'polytoken',
          env: launchEnv,
          isValidPtyId: () => false,
          beginLaunch: server.beginRelayLaunch
        },
        async (signal) => {
          expect(signal).toBeUndefined()
        }
      )
      await withPolytokenWslRelayLaunch(
        {
          enabled: true,
          ptyId: 'pty-after-move',
          launchAgent: 'polytoken',
          env: launchEnv,
          isLiveReattach: async () => true,
          beginLaunch: server.beginRelayLaunch
        },
        async (signal) => {
          expect(signal).toBeUndefined()
        }
      )
      expect(await admit(saved, 'after-move', movedPane)).toBe(true)
      await expect(
        withPolytokenWslRelayLaunch(
          {
            enabled: true,
            ptyId: 'pty-fail',
            launchAgent: 'polytoken',
            env: launchEnv,
            beginLaunch: server.beginRelayLaunch
          },
          async (signal) => {
            await prepareWslPolytokenLaunch(deps, state, {
              signal: signal!,
              command: 'polytoken continue 0a78mj-stock',
              env: launchEnv
            })
            expect(await admit(saved, 'failed-launch', movedPane)).toBe(true)
            throw new Error('prep failed')
          }
        )
      ).rejects.toThrow('prep failed')
      expect(await admit(saved, 'failed-launch', movedPane)).toBe(false)
      // Failed replacement prep must leave the live incumbent intact.
      expect(await admit(saved, 'after-move', movedPane)).toBe(true)
      // A newer launch must survive a stale failing launch's release().
      let rejectStale!: (error: Error) => void
      const stale = withPolytokenWslRelayLaunch(
        {
          enabled: true,
          ptyId: 'pty-stale',
          launchAgent: 'polytoken',
          env: launchEnv,
          beginLaunch: server.beginRelayLaunch
        },
        () =>
          new Promise((_, reject) => {
            rejectStale = reject
          })
      )
      identity.launchToken = 'winner'
      await prepare('pty-winner', movedPane)
      server.commitRelayLaunch(movedPane, 'pty-winner')
      rejectStale(new Error('stale failed'))
      await expect(stale).rejects.toThrow('stale failed')
      expect(await admit(saved, 'winner', movedPane)).toBe(true)
      expect(await admit(saved, 'after-move', movedPane)).toBe(false)
      permitted = false
      expect(await admit(saved, 'winner', movedPane)).toBe(false)
    } finally {
      guest.dispose()
      mux.dispose()
      await rm(home, { recursive: true, force: true })
    }
  }
)
