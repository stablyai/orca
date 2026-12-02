import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { createAgentHookConsentService } from './agent-hook-consent-service'
import { getPosixManagedCommand } from '../../cursor/hook-script'
import { removeWslGuestAgentHooks } from '../../../wsl-guest/commands/agent-hook-removal'

let home: string
let userData: string

vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => userData, isPackaged: () => false })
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
    const unownedHooksPath = join(unownedHome, 'hooks.json')
    const userHook = { hooks: [{ type: 'command', command: 'echo user-hook' }] }
    const managedHook = {
      hooks: [{ type: 'command', command: `sh "${home}/.orca/agent-hooks/codex-hook.sh"` }]
    }
    const original = JSON.stringify({ hooks: { Stop: [managedHook, userHook] } })
    putFile(savedHooksPath, original)
    putFile(join(savedHome, '.orca-managed-home'), 'saved\n')
    putFile(join(savedHome, 'auth.json'), 'test credentials')
    putFile(unownedHooksPath, original)

    const makeAccount = (id: string, managedHomePath: string): CodexManagedAccount => ({
      id,
      managedHomePath,
      email: '',
      createdAt: 0,
      updatedAt: 0,
      lastAuthenticatedAt: 0
    })
    let settings: Partial<GlobalSettings> = {
      agentHookConsent: { codex: 'granted' },
      codexManagedAccounts: [makeAccount('saved', savedHome), makeAccount('unowned', unownedHome)]
    }
    const service = createAgentHookConsentService(
      {
        getSettings: () => settings,
        updateSettings: (patch) => {
          settings = { ...settings, ...patch }
        }
      },
      { shouldHydrateShellPath: false }
    )

    await service.decide(['codex'], 'declined')

    expect(JSON.parse(readFileSync(savedHooksPath, 'utf8'))).toEqual({
      hooks: { Stop: [userHook] }
    })
    expect(readFileSync(join(savedHome, 'auth.json'), 'utf8')).toBe('test credentials')
    expect(readFileSync(unownedHooksPath, 'utf8')).toBe(original)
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
