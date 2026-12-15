import { HOST_MODEL_CATALOG_ACCOUNT_SETTINGS } from '../../shared/agent-session/options/model-catalog/host-model-catalog-snapshot-rules'
import {
  shouldWarmAccountCatalog,
  nextCatalogSelection,
  type CatalogSelection
} from '../../shared/settings/managed-catalog-selection'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { ClaudeManagedAccount } from '../../shared/agent-accounts/managed-account-types'
import { createEmptyRateLimitState } from '../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { ClaudeAccountSelection } from './selection/claude-account-selection'
import { ClaudeAccountService } from './service'
import { claudeStateFile } from './sign-in/claude-account-folder'

// Listing accounts must never reach the real Keychain.
vi.mock('../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null
}))

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

const account: ClaudeManagedAccount = {
  id: 'a',
  email: 'a@example.test',
  managedAuthPath: '',
  managedAuthRuntime: 'host',
  wslDistro: null,
  authMethod: 'subscription-oauth',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
}

// Idle chats move to the selected account only on a `committed()` that still holds when they stop,
// so a check told about a selection that new launches don't follow could stop chats wrongly.
it('tells chat checks only when a selection settles, and none while it is uncertain', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-selection-settle-'))
  roots.push(root)
  let settings: GlobalSettings = {
    ...getDefaultSettings('/tmp'),
    claudeManagedAccounts: [account],
    activeClaudeManagedAccountId: 'a',
    activeClaudeManagedAccountIdsByRuntime: { host: 'a', wsl: {} }
  }
  const runtimeAuth = {
    router: {
      accountHome: (id: string) => join(root, id, 'home'),
      userConfigDir: () => join(root, 'personal'),
      systemDefaultHome: () => join(root, 'personal'),
      copiedLoginIntoSystemDefault: () => false,
      coveredBySystemDefault: () => false,
      userHome: '/unused',
      systemDefaultLoginAsync: async () => null
    },
    syncForCurrentSelection: vi.fn(async () => {}),
    publishAll: vi.fn(async () => {}),
    prepareAccountFolder: vi.fn(),
    removeAccountFolder: vi.fn(),
    getRuntimeConfigDir: () => '/unused'
  }
  const service = new ClaudeAccountService(
    {
      getSettings: () => settings,
      updateSettings: (patch) => {
        settings = { ...settings, ...patch }
      }
    },
    {
      evictInactiveClaudeCache: vi.fn(),
      refreshForClaudeAccountChange: vi.fn(async () => createEmptyRateLimitState())
    },
    runtimeAuth
  )
  const told: (() => boolean)[] = []
  service.onSelectionApplied((committed) => told.push(committed))

  await service.selectAccount(null)
  expect(told).toHaveLength(1)
  expect(told[0]!()).toBe(true)

  // Refused before anything was saved: nothing moved, so no one is told and the check stands.
  await expect(service.selectAccount('missing')).rejects.toThrow()
  expect(told).toHaveLength(1)
  expect(told[0]!()).toBe(true)

  // Publishing fails and the earlier selection is republished: checks run again against it.
  runtimeAuth.syncForCurrentSelection.mockRejectedValueOnce(new Error('publish failed'))
  await expect(service.selectAccount(null)).rejects.toThrow('publish failed')
  expect(told).toHaveLength(2)
  expect(told[0]!()).toBe(false)
  expect(told[1]!()).toBe(true)

  // The restore fails too: no check may act until a later change settles, which tells them again.
  runtimeAuth.syncForCurrentSelection.mockRejectedValueOnce(new Error('publish failed'))
  runtimeAuth.publishAll.mockRejectedValueOnce(new Error('restore failed'))
  await expect(service.selectAccount(null)).rejects.toThrow('publish failed')
  expect(told).toHaveLength(2)
  expect(told[1]!()).toBe(false)
  await expect(service.selectAccount('missing')).rejects.toThrow()
  expect(told).toHaveLength(2)
  await service.selectAccount(null)
  expect(told).toHaveLength(3)
  expect(told[2]!()).toBe(true)
})

it.each([
  { organizationUuid: 'org-c', expected: [] },
  { organizationUuid: 'different-org', expected: ['roster'] }
])(
  'reconciles Claude organization metadata and refreshes only for identity or manual changes ($organizationUuid)',
  async ({ organizationUuid, expected }) => {
    const root = mkdtempSync(join(tmpdir(), 'claude-selection-origin-'))
    roots.push(root)
    const accountB: ClaudeManagedAccount = { ...account, id: 'b', email: 'b@example.test' }
    const { mkdirSync } = await import('node:fs')
    const accountC = {
      ...account,
      id: 'c',
      email: 'c@example.test',
      organizationUuid,
      organizationName: 'Old'
    }
    for (const id of ['a', 'b', 'c']) {
      const dir = join(root, id, 'home')
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        claudeStateFile(dir),
        JSON.stringify({
          oauthAccount: {
            emailAddress: `${id}@example.test`,
            ...(id === 'c' ? { organizationUuid: 'org-c', organizationName: 'Renamed' } : {})
          }
        })
      )
      writeFileSync(
        join(dir, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
      )
    }
    let settings: GlobalSettings = {
      ...getDefaultSettings('/tmp'),
      claudeManagedAccounts: [account, accountB, accountC],
      activeClaudeManagedAccountId: 'a',
      activeClaudeManagedAccountIdsByRuntime: { host: 'a', wsl: {} }
    }
    const runtimeAuth = {
      router: {
        accountHome: (id: string) => join(root, id, 'home'),
        userConfigDir: () => join(root, 'personal'),
        systemDefaultHome: () => join(root, 'personal'),
        copiedLoginIntoSystemDefault: () => false,
        coveredBySystemDefault: () => false,
        userHome: '/unused',
        systemDefaultLoginAsync: async () => null
      },
      syncForCurrentSelection: vi.fn(async () => {}),
      publishAll: vi.fn(async () => {}),
      prepareAccountFolder: vi.fn(),
      removeAccountFolder: vi.fn(),
      getRuntimeConfigDir: () => '/unused'
    }
    const warmups: string[] = []
    const preloads: string[] = []
    let selection: CatalogSelection | undefined
    const service = new ClaudeAccountService(
      {
        getSettings: () => settings,
        updateSettings: (patch, options) => {
          const next = nextCatalogSelection(
            settings,
            patch,
            selection,
            options?.automaticAccountSelection
          )
          const updated = { ...settings, ...patch }
          if (
            HOST_MODEL_CATALOG_ACCOUNT_SETTINGS.some((key) => updated[key] !== settings[key]) &&
            (next === selection || !next?.skipPreload)
          ) {
            preloads.push(patch.activeClaudeManagedAccountId ?? 'roster')
          }
          selection = next
          if (shouldWarmAccountCatalog(patch, options?.automaticAccountSelection)) {
            warmups.push(patch.activeClaudeManagedAccountId ?? 'roster')
          }
          settings = updated
        }
      },
      {
        evictInactiveClaudeCache: vi.fn(),
        refreshForClaudeAccountChange: vi.fn(async () => createEmptyRateLimitState())
      },
      runtimeAuth
    )
    const origins: (boolean | undefined)[] = []
    service.onSelectionApplied((_committed, details) => origins.push(details?.automatic))

    await service.selectHostAccountIfIdle('b', () => {})
    expect(settings.claudeManagedAccounts.find((a) => a.id === 'c')?.organizationName).toBe(
      'Renamed'
    )
    expect(preloads).toEqual(expected)
    expect(warmups).toEqual(expected)
    await service.selectAccount('a')
    expect(warmups).toEqual([...expected, 'a'])
    expect(preloads).toEqual([...expected, 'a'])
    expect(origins).toEqual([true, undefined])
  }
)

it.each([false, true])(
  'returns the committed login and order on the first read (listener throws: %s)',
  (listenerThrows) => {
    const root = mkdtempSync(join(tmpdir(), 'claude-observed-login-'))
    roots.push(root)
    writeFileSync(
      claudeStateFile(root),
      JSON.stringify({ oauthAccount: { emailAddress: 'replacement@example.test' } })
    )
    let settings: GlobalSettings = {
      ...getDefaultSettings('/tmp'),
      claudeManagedAccounts: [
        account,
        { ...account, id: 'newer', email: 'newer@example.test', updatedAt: 2 }
      ]
    }
    const selection = new ClaudeAccountSelection(
      {
        getSettings: () => settings,
        updateSettings: (patch, options) => {
          settings = { ...settings, ...patch }
          if (listenerThrows && patch.claudeManagedAccounts && options?.notifyListeners) {
            throw new Error('settings listener failed')
          }
        }
      },
      {
        evictInactiveClaudeCache: () => {},
        refreshForClaudeAccountChange: async () => createEmptyRateLimitState()
      },
      {
        router: {
          accountHome: (id) => (id === 'a' ? root : join(root, id)),
          userConfigDir: () => join(root, 'personal'),
          systemDefaultHome: () => join(root, 'personal'),
          copiedLoginIntoSystemDefault: () => false,
          coveredBySystemDefault: () => false
        },
        syncForCurrentSelection: vi.fn(),
        publishAll: vi.fn(),
        prepareAccountFolder: vi.fn(),
        removeAccountFolder: vi.fn()
      }
    )
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { accounts } = selection.list()
      const observed = accounts.find(({ id }) => id === 'a')
      expect(observed).not.toHaveProperty('needsSignIn', true)
      expect(observed).toMatchObject({ email: 'replacement@example.test', updatedAt: 100 })
      expect(accounts.map(({ id }) => id)).toEqual(['a', 'newer'])
      expect(selection.list().accounts).toEqual(accounts)
    } finally {
      clock.mockRestore()
      warn.mockRestore()
    }
  }
)
