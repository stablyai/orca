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
import {
  checkClaudeEndpointHold,
  hashClaudeUsageToken,
  recordClaudeHttpDenialSync,
  resetClaudeUsageHolds,
  resolveClaudeUsageHomeKey
} from '../rate-limits/providers/claude/claude-usage-holds'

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

it.each([false, true])(
  'returns the committed same-identity metadata and order on the first read (listener throws: %s)',
  (listenerThrows) => {
    const root = mkdtempSync(join(tmpdir(), 'claude-observed-login-'))
    roots.push(root)
    writeFileSync(
      claudeStateFile(root),
      JSON.stringify({
        oauthAccount: { emailAddress: 'A@example.test', organizationName: 'Acme Corp' }
      })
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
      expect(observed).toMatchObject({
        email: 'A@example.test',
        organizationName: 'Acme Corp',
        updatedAt: 100
      })
      expect(accounts.map(({ id }) => id)).toEqual(['a', 'newer'])
      expect(selection.list().accounts).toEqual(accounts)
    } finally {
      clock.mockRestore()
      warn.mockRestore()
    }
  }
)

it('evicts inactive Claude cache before async syncForCurrentSelection and clears holds only for unshared deleted folders', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-selection-remove-'))
  roots.push(root)
  resetClaudeUsageHolds()
  try {
    let settings: GlobalSettings = {
      ...getDefaultSettings('/tmp'),
      claudeManagedAccounts: [
        account,
        { ...account, id: 'b', email: 'b@example.test', updatedAt: 2 },
        { ...account, id: 'b-shared', email: 'b2@example.test', updatedAt: 3 }
      ],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: {} }
    }
    const events: string[] = []
    const syncGate = Promise.withResolvers<void>()
    let postSaveSyncStarted = false
    const accountHome = (id: string) => join(root, id === 'b-shared' ? 'b' : id, 'home')
    const selection = new ClaudeAccountSelection(
      {
        getSettings: () => settings,
        updateSettings: (p) => {
          settings = { ...settings, ...p }
          void (p.claudeManagedAccounts && events.push('saveSettings'))
        }
      },
      {
        evictInactiveClaudeCache: (id) => void events.push(`evict:${id}`),
        refreshForClaudeAccountChange: vi.fn(async () => createEmptyRateLimitState())
      },
      {
        router: {
          accountHome,
          userConfigDir: () => join(root, 'personal'),
          systemDefaultHome: () => join(root, 'personal'),
          copiedLoginIntoSystemDefault: () => false,
          coveredBySystemDefault: () => false
        },
        syncForCurrentSelection: vi.fn(async () => {
          if (!settings.claudeManagedAccounts.some((e) => e.id === 'a') && !postSaveSyncStarted) {
            postSaveSyncStarted = true
            events.push('postSaveSync')
            await syncGate.promise
          }
        }),
        publishAll: vi.fn(async () => {}),
        prepareAccountFolder: vi.fn(),
        removeAccountFolder: vi.fn(async () => {})
      }
    )
    const dig = hashClaudeUsageToken('tok-x')
    const [keyA, keyB] = ['a', 'b'].map((id) =>
      resolveClaudeUsageHomeKey({ configDir: accountHome(id) })
    )
    recordClaudeHttpDenialSync(keyA!, dig, 'base', 401)
    recordClaudeHttpDenialSync(keyB!, dig, 'base', 401)

    const removingA = selection.remove('a')
    for (let i = 0; i < 6 && !postSaveSyncStarted; i++) {
      await Promise.resolve()
    }
    expect(events).toEqual(['saveSettings', 'evict:a', 'postSaveSync'])
    syncGate.resolve()
    await removingA
    expect(checkClaudeEndpointHold(keyA!, dig, 'base', false)).toBeNull()

    await selection.remove('b')
    expect(checkClaudeEndpointHold(keyB!, dig, 'base', false)).not.toBeNull()
  } finally {
    resetClaudeUsageHolds()
  }
})
