import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import { applyClaudeLaunchPreparation } from '../runtime-auth/environment'
import { ClaudeAccountService } from '../service'
import { sameAccountLogin } from '../../providers/accounts/automatic-switch-source-recording'
import { claudeRecoveryLogin } from '../../providers/accounts/next-account-sign-in'

vi.mock('../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null,
  execSecurityCommand: async () => {
    throw Object.assign(new Error('not found'), { code: 44 })
  }
}))

const TOKEN = 'sk-ant-oat01-fake-token-one'
const RENEWED = 'sk-ant-oat01-fake-token-two'

let root: string
let settings: GlobalSettings
let router: ClaudeProfileRouter
let service: ClaudeAccountService
const runLogin = vi.fn(async () => '')

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'claude-setup-token-'))
  mkdirSync(join(root, '.claude'))
  // System default is signed in to the address the token account is named after.
  writeFileSync(
    join(root, '.claude.json'),
    JSON.stringify({ oauthAccount: { emailAddress: 'work@example.test' } })
  )
  settings = getDefaultSettings('/tmp')
  router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: join(root, 'data'),
    userHome: root,
    env: {}
  })
  service = new ClaudeAccountService(
    {
      getSettings: () => settings,
      updateSettings: (p) => (settings = { ...settings, ...p }),
      updateSettingsAndFlush: async (patch, options) => {
        settings = { ...settings, ...patch, ...options?.deriveUpdates?.(settings) }
        return settings
      }
    },
    {
      evictInactiveClaudeCache: vi.fn(),
      refreshForClaudeAccountChange: vi.fn(async () => createEmptyRateLimitState())
    },
    {
      router,
      syncForCurrentSelection: async () => router.publish(),
      publishAll: async () => router.publish(),
      prepareAccountFolder: async (id: string) => {
        const home = await router.prepareAccount(id)
        return { configDir: home, readPath: home }
      },
      removeAccountFolder: (id: string) => router.removeAccount(id),
      getRuntimeConfigDir: () => join(root, '.claude')
    },
    runLogin
  )
})
afterEach(() => {
  runLogin.mockClear()
  rmSync(root, { recursive: true, force: true })
})

const settingsFile = (id: string) => join(router.accountHome(id), 'settings.json')
const savedToken = (id: string) =>
  JSON.parse(readFileSync(settingsFile(id), 'utf8')).env?.CLAUDE_CODE_OAUTH_TOKEN

it('keeps the token in the account folder only, and routes launches there', async () => {
  const added = await service.addSetupTokenAccount('work@example.test', TOKEN)
  const [account] = added.accounts
  expect(account).toMatchObject({
    email: 'work@example.test',
    setupTokenAddedAt: expect.any(Number)
  })
  expect(account.needsSignIn).toBeUndefined()
  expect(savedToken(account.id)).toBe('sk-ant-oat01-fake-token-one')
  expect(JSON.stringify([added, settings])).not.toContain('fake-token')

  await service.selectAccount(account.id)
  const launch = await router.prepareLaunch()
  const env: Record<string, string> = { CLAUDE_CODE_OAUTH_TOKEN: 'inherited-fake' }
  applyClaudeLaunchPreparation(env, launch)
  expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  expect(env.CLAUDE_CONFIG_DIR).toBe(router.accountHome(account.id))

  const file = settingsFile(account.id)
  await service.removeAccount(account.id)
  expect(() => statSync(file)).toThrow('ENOENT')
})

it('keeps the token private when shared settings change', async () => {
  const added = await service.addSetupTokenAccount('Work', TOKEN)
  const id = added.accounts[0].id
  const shared = join(root, '.claude', 'settings.json')
  writeFileSync(shared, JSON.stringify({ model: 'opus' }), { mode: 0o644 })
  await router.prepareAccount(id)

  const file = JSON.parse(readFileSync(settingsFile(id), 'utf8'))
  expect(file).toMatchObject({
    model: 'opus',
    env: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-fake-token-one' }
  })
  expect(readFileSync(shared, 'utf8')).toBe('{"model":"opus"}')
  if (process.platform !== 'win32') {
    expect(statSync(settingsFile(id)).mode & 0o777).toBe(0o600)
  }
})

it('replaces an expired token in place and never starts a browser sign-in', async () => {
  const added = await service.addSetupTokenAccount('Work', TOKEN)
  const id = added.accounts[0].id
  await service.addSetupTokenAccount('Other', TOKEN)
  // Automatic switching may move to it while its token is usable, and not once it expired.
  const beforeRenewal = settings.claudeManagedAccounts[0]
  // Settings writes drop the cooldown of an account whose login changed.
  expect(sameAccountLogin(beforeRenewal, { ...beforeRenewal })).toBe(true)
  const canSwitchTo = async () => {
    const login = await claudeRecoveryLogin(router, {})(settings.claudeManagedAccounts[0])
    return login.covered === false && login.checkLogin?.()
  }
  expect(await canSwitchTo()).toBe(true)
  settings = {
    ...settings,
    claudeManagedAccounts: settings.claudeManagedAccounts.map((entry) => ({
      ...entry,
      setupTokenAddedAt: 1,
      signedOutAt: 2
    }))
  }
  expect(await canSwitchTo()).toBe(false)
  await expect(service.reauthenticateAccount(id)).rejects.toThrow('claude setup-token')
  await expect(service.beginSignIn({ accountId: id })).rejects.toThrow('claude setup-token')
  expect(runLogin).not.toHaveBeenCalled()

  const renewed = await service.addSetupTokenAccount('work', RENEWED)
  expect(renewed.accounts).toHaveLength(2)
  expect(settings.claudeManagedAccounts.map((entry) => entry.email)).toEqual(['Work', 'Other'])
  expect(savedToken(id)).toBe('sk-ant-oat01-fake-token-two')
  expect(sameAccountLogin(beforeRenewal, settings.claudeManagedAccounts[0])).toBe(false)
  await service.selectAccount(id)
  writeFileSync(settingsFile(id), '{}')
  await expect(service.selectAccount(id)).rejects.toThrow('claude setup-token')
  expect(settings.claudeManagedAccounts[0].signedOutAt).toBeUndefined()
  expect(settings.claudeManagedAccounts[0].setupTokenAddedAt).toBeGreaterThan(1)
})

it('refuses something that is not a setup token without repeating it', async () => {
  const refused = service.addSetupTokenAccount('Work', 'sk-ant-api03-fake-key')
  await expect(refused).rejects.toThrow('claude setup-token')
  await expect(refused).rejects.not.toThrow('fake-key')
  expect(settings.claudeManagedAccounts).toEqual([])
})
