import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type * as ProperLockfile from 'proper-lockfile'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import { registerWslHookFsHandlers } from '../../../wsl-guest/commands/wsl-hook-fs-bridge'
import { RelayDispatcher } from '../../../wsl-guest/transport/publication/dispatcher'
import { claudeHookService } from '../../claude/hook-service'
import { claudeProfileMarkerPath } from '../../claude-accounts/profiles/claude-profile-paths'
import { withFileTransactionLock } from '../../filesystem/file-transaction-lock'
import {
  wslClaudeProfile,
  wslClaudeSettingsLockPath
} from '../../claude-accounts/profiles/wsl/claude-profile-wsl-paths'
import { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'
import { createWslHookSftpAdapter } from './wsl-hook-fs-adapter'
import type { WslRelayDistroState } from './wsl-hook-relay-state'
import { WslClaudeHookTargets } from './wsl-claude-hook-targets'

const beforeRename = vi.hoisted((): { run?: (source: string, target: string) => void } => ({}))
const beforeLock = vi.hoisted((): { run?: () => void } => ({}))
vi.mock('proper-lockfile', async (importOriginal) => {
  const actual = await importOriginal<typeof ProperLockfile>()
  return {
    ...actual,
    lock(...args: Parameters<typeof actual.lock>) {
      beforeLock.run?.()
      return actual.lock(...args)
    }
  }
})
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    renameSync(source: string, target: string) {
      beforeRename.run?.(source, target)
      actual.renameSync(source, target)
    }
  }
})

function connect(home: string) {
  let onData: (data: Buffer) => void
  const dispatcher = new RelayDispatcher((data) => queueMicrotask(() => onData(data)))
  registerWslHookFsHandlers(dispatcher, home)
  const mux = new SshChannelMultiplexer({
    write: (data) => {
      queueMicrotask(() => dispatcher.feed(data))
    },
    onData: (listener) => {
      onData = listener
    },
    onClose: () => {},
    close: () => dispatcher.dispose()
  })
  return mux
}

it.skipIf(process.platform === 'win32')(
  'removes the WSL hook and profile copy after an overlapping install and a disconnected retry',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'wsl-hook-remove-'))
    const distro = 'fixture-linux'
    const configPath = join(home, '.claude', 'settings.json')
    const scriptPath = join(home, '.orca', 'agent-hooks', 'claude-hook.sh')
    const configTarget = join(home, 'dotfiles', 'claude-settings.json')
    const userConfig = {
      theme: 'dark',
      hooks: {
        Stop: [
          {
            hooks: [
              { type: 'command', command: '/bin/echo user-hook' },
              { type: 'command', command: '/bin/sh /home/project/agent-hooks/claude-hook.sh' },
              { type: 'command', command: `printf user; /bin/sh ${scriptPath}` }
            ]
          }
        ],
        PreCompact: []
      }
    }
    const { profile } = wslClaudeProfile(home, distro, 'fixture-profile')
    const profilePath = join(profile.home, 'settings.json')
    const states = new Map<string, WslRelayDistroState>()
    const targets = new WslClaudeHookTargets()
    const mux = connect(home)
    try {
      await mkdir(dirname(configPath), { recursive: true })
      await writeFile(configPath, JSON.stringify(userConfig))
      const installed = await claudeHookService.installRemote(createWslHookSftpAdapter(mux), home)
      expect(installed.state).toBe('installed')
      const installedSettings = JSON.parse(await readFile(configPath, 'utf8'))
      // The existing installer normalizes commands by suffix. Add the user's hand-written hook
      // after installation to exercise the ownership distinction during WSL removal.
      installedSettings.hooks.Stop[0].hooks.splice(1, 0, userConfig.hooks.Stop[0].hooks[1])
      const installedConfig = JSON.stringify(installedSettings)
      await writeFile(scriptPath, '#!/bin/sh\nprintf user-launcher\n')
      await mkdir(dirname(configTarget))
      await writeFile(configTarget, installedConfig)
      await rm(configPath)
      await symlink(configTarget, configPath)
      const realConfigTarget = realpathSync(configTarget)

      targets.noteInstall({ home, distro, agent: 'claude' })
      const [disconnected] = await targets.access(states, ['claude'], true)
      expect(disconnected).toMatchObject({
        state: 'error',
        detail: 'Open a terminal in fixture-linux, then retry.'
      })
      expect(await readFile(configTarget, 'utf8')).toBe(installedConfig)

      const installation = Promise.withResolvers<void>()
      states.set(distro, {
        distro,
        mux,
        guestHome: home,
        phase: 'running',
        launchKinds: new Set(),
        failures: 0,
        cooldownUntil: 0,
        installation: installation.promise
      })
      const profileCopied = Promise.withResolvers<void>()
      const finishSetup = Promise.withResolvers<void>()
      const setup = withFileTransactionLock(wslClaudeSettingsLockPath(home), async () => {
        await mkdir(profile.home, { recursive: true })
        await writeFile(profilePath, installedConfig)
        profileCopied.resolve()
        await finishSetup.promise
        await writeFile(
          claudeProfileMarkerPath(profile),
          JSON.stringify({ version: 1, accountId: 'fixture-profile', runtime: 'wsl', distro })
        )
      })
      await profileCopied.promise
      const removalEnteredLock = Promise.withResolvers<void>()
      beforeLock.run = removalEnteredLock.resolve
      const removal = targets.access(states, ['claude'], true)
      beforeRename.run = (source, target) => {
        if (source === realConfigTarget && target.endsWith('.orca-guarded')) {
          beforeRename.run = undefined
          const concurrent = JSON.parse(readFileSync(source, 'utf8'))
          writeFileSync(source, JSON.stringify({ ...concurrent, model: 'saved-concurrently' }))
        }
      }
      installation.resolve()
      const premature = await Promise.race([
        removal.then(() => true),
        removalEnteredLock.promise.then(() => false)
      ])
      finishSetup.resolve()
      await setup
      expect(premature).toBe(false)
      expect(await removal).toMatchObject([{ state: 'not_installed', managedHooksPresent: false }])
      expect((await lstat(configPath)).isSymbolicLink()).toBe(true)
      expect(JSON.parse(await readFile(configTarget, 'utf8'))).toEqual({
        ...userConfig,
        model: 'saved-concurrently'
      })
      expect(JSON.parse(await readFile(profilePath, 'utf8'))).toEqual(userConfig)
      expect(await readFile(scriptPath, 'utf8')).toBe('#!/bin/sh\nprintf user-launcher\n')
    } finally {
      beforeRename.run = undefined
      beforeLock.run = undefined
      mux.dispose()
      await rm(home, { recursive: true, force: true })
    }
  }
)
