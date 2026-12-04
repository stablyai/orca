import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { applyAgentStatusHooksEnabled } from './managed-agent-hook-controls'
import { getPosixManagedCommand } from '../../cursor/hook-script'
import { removeWslGuestAgentHooks } from '../../../wsl-guest/commands/agent-hook-removal'
import { buildCodexHookCommand } from '../../codex/hooks/definitions/codex-hook-command-form'
import {
  buildCodexManagedHook,
  getManagedScriptPath
} from '../../codex/hooks/definitions/codex-hook-definition'
import { computeCodexTrustKey } from '../../codex/trust/identity/codex-trust-identity'
import { getCodexHookTrustMemoPath } from '../../codex/trust/hooks/codex-hook-trust-memo'
import {
  readHookTrustEntries,
  upsertHookTrustEntries
} from '../../codex/trust/toml/config-toml-trust'
import { HERMES_PLUGIN_MARKER } from '../../hermes/hermes-managed-plugin-source'

let home: string
let userData: string

vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => userData, isPackaged: () => false })
}))
vi.mock('../wsl-relay/wsl-guest-hook-removal', () => ({
  removeRunningWslGuestHooks: async () => new Set()
}))
vi.mock('../../codex/trust/project-trust/codex-project-trust-worker-spawn', async () => ({
  spawnCodexProjectTrustWorker: (
    await import('../../codex/trust/project-trust/codex-project-trust-worker.test-fixture')
  ).codexProjectTrustTestWorker.factory
}))

function putFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-hook-removal-'))
  userData = join(home, 'orca-data')
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('ORCA_USER_DATA_PATH', userData)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe('removing Orca hooks', () => {
  it('cleans inactive saved Codex accounts without touching credentials or unowned homes', async () => {
    const savedHome = join(userData, 'codex-accounts', 'saved', 'home')
    const unownedHome = join(userData, 'codex-accounts', 'unowned', 'home')
    const savedHooksPath = join(savedHome, 'hooks.json')
    const savedConfigPath = join(savedHome, 'config.toml')
    const unownedHooksPath = join(unownedHome, 'hooks.json')
    const userCommand = `sh "${home}/tools/agent-hooks/codex-hook.sh"`
    const userHook = {
      hooks: [
        { type: 'command', command: userCommand },
        {
          type: 'command',
          command: 'C:/Users/user/tools/agent-hooks/orca-agent-hook.exe',
          args: ['codex']
        }
      ]
    }
    const managedCommand = buildCodexHookCommand(getManagedScriptPath())
    const managed = buildCodexManagedHook(managedCommand, 'Stop')
    const managedHook = { hooks: [managed] }
    const original = JSON.stringify({ hooks: { Stop: [managedHook, userHook] } })
    putFile(savedHooksPath, original)
    putFile(join(savedHome, '.orca-managed-home'), 'saved\n')
    putFile(join(savedHome, 'auth.json'), 'test credentials')
    putFile(unownedHooksPath, original)
    const userTrust = {
      sourcePath: savedHooksPath,
      eventLabel: 'stop' as const,
      groupIndex: 1,
      handlerIndex: 0,
      command: userCommand
    }
    putFile(savedConfigPath, 'model = "fixture-model"\n')
    upsertHookTrustEntries(savedConfigPath, [
      userTrust,
      {
        ...userTrust,
        groupIndex: 0,
        command: managedCommand,
        timeoutSec: managed.timeout,
        statusMessage: managed.statusMessage
      }
    ])

    const makeAccount = (id: string, managedHomePath: string): CodexManagedAccount => ({
      id,
      managedHomePath,
      email: '',
      createdAt: 0,
      updatedAt: 0,
      lastAuthenticatedAt: 0
    })
    const settings = {
      codexManagedAccounts: [makeAccount('saved', savedHome), makeAccount('unowned', unownedHome)]
    }
    await applyAgentStatusHooksEnabled(false, settings, { keepSharedEntries: true })
    expect(readFileSync(savedHooksPath, 'utf8')).toBe(original)
    await applyAgentStatusHooksEnabled(false, settings)

    expect(JSON.parse(readFileSync(savedHooksPath, 'utf8'))).toEqual({
      hooks: { Stop: [userHook] }
    })
    expect(readFileSync(join(savedHome, 'auth.json'), 'utf8')).toBe('test credentials')
    expect(readFileSync(unownedHooksPath, 'utf8')).toBe(original)
    expect([...readHookTrustEntries(savedConfigPath).keys()]).toEqual([
      computeCodexTrustKey({ ...userTrust, groupIndex: 0 })
    ])
    expect(readFileSync(savedConfigPath, 'utf8')).toContain('model = "fixture-model"')
  })

  it('strips only the selected agent’s managed guest entries and preserves user entries', async () => {
    const cursorConfig = join(home, '.cursor', 'hooks.json')
    const userHook = { command: 'echo user-hook' }
    const command = getPosixManagedCommand(
      join(home, '.orca', 'agent-hooks', 'cursor-hook.sh'),
      'stop'
    )
    putFile(cursorConfig, JSON.stringify({ version: 1, hooks: { stop: [{ command }, userHook] } }))

    expect(await removeWslGuestAgentHooks(['cursor'])).toEqual([])

    expect(JSON.parse(readFileSync(cursorConfig, 'utf8'))).toEqual({
      version: 1,
      hooks: { stop: [userHook] }
    })
  })

  it.each([
    ['unreadable JSON', 'unreadable memo'],
    ['invalid version map', '{"binaries":{},"versions":[]}'],
    [
      'invalid hash record',
      '{"binaries":{},"versions":{"1":{"command":"orca","hashes":{"stop":"valid","pre_tool_use":123}}}}'
    ]
  ])('reports saved Codex cleanup as failed for %s', async (_case, memo) => {
    const id = 'saved'
    const managedHomePath = join(userData, 'codex-accounts', id, 'home')
    putFile(join(managedHomePath, '.orca-managed-home'), `${id}\n`)
    putFile(getCodexHookTrustMemoPath(), memo)
    const result = await applyAgentStatusHooksEnabled(
      true,
      {
        codexManagedAccounts: [
          { id, managedHomePath, email: '', createdAt: 0, updatedAt: 0, lastAuthenticatedAt: 0 }
        ],
        disabledTuiAgents: ['codex']
      },
      { agents: ['codex'], shouldHydrateShellPath: false }
    )

    expect(result).toMatchObject([{ agent: 'codex', state: 'error', configPath: managedHomePath }])
  })

  it('cleans the remaining owned Hermes plugin file after an interrupted guest removal', async () => {
    const hermesHome = join(home, '.hermes')
    vi.stubEnv('HERMES_HOME', hermesHome)
    const plugin = join(hermesHome, 'profiles', 'work', 'plugins', 'orca-status')
    const ownedFile = join(plugin, '__init__.py')
    const userFile = join(plugin, 'notes.txt')
    putFile(ownedFile, `# ${HERMES_PLUGIN_MARKER}\n`)
    putFile(userFile, 'keep')

    expect(await removeWslGuestAgentHooks(['hermes'])).toEqual([])

    expect(existsSync(ownedFile)).toBe(false)
    expect(readFileSync(userFile, 'utf8')).toBe('keep')
  })

  it.skipIf(process.platform === 'win32')(
    'reports a guest Hermes profile enumeration error',
    async () => {
      const hermesHome = join(home, '.hermes')
      const defaultPluginFile = join(hermesHome, 'plugins', 'orca-status', '__init__.py')
      putFile(defaultPluginFile, `# ${HERMES_PLUGIN_MARKER}\n`)
      vi.stubEnv('HERMES_HOME', hermesHome)
      symlinkSync('profiles', join(hermesHome, 'profiles'))

      expect(await removeWslGuestAgentHooks(['hermes'])).toEqual(['hermes'])
      expect(existsSync(defaultPluginFile)).toBe(false)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'leaves guest hook files redirected outside the guest home alone',
    async () => {
      const guestHome = join(home, 'guest')
      vi.stubEnv('HOME', guestHome)
      const configPath = join(home, 'outside', 'hooks.json')
      const guestConfigPath = join(guestHome, '.cursor', 'hooks.json')
      const command = getPosixManagedCommand(
        join(guestHome, '.orca', 'agent-hooks', 'cursor-hook.sh'),
        'stop'
      )
      const config = JSON.stringify({ version: 1, hooks: { stop: [{ command }] } })
      putFile(configPath, config)
      mkdirSync(dirname(guestConfigPath), { recursive: true })
      symlinkSync(configPath, guestConfigPath)

      expect(await removeWslGuestAgentHooks(['cursor'])).toEqual(['cursor'])
      expect(readFileSync(configPath, 'utf8')).toBe(config)
    }
  )
})
