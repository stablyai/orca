import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { createEmptyRateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { automaticAccountSwitchAfter } from '../../../shared/settings/host-owned-settings'
import { ClaudeAccountService } from '../../claude-accounts/service'
import { CodexAccountService } from '../../codex-accounts/service'

// Listing accounts must never reach the real Keychain.
vi.mock('../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null
}))

afterEach(() => vi.restoreAllMocks())

const saved = (id: string) => ({
  id,
  email: `${id}@example.test`,
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
})

function settingsStore(initial: Partial<GlobalSettings>) {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/tmp'),
    automaticAccountSwitching: true,
    ...initial
  }
  return {
    getSettings: () => settings,
    updateSettings: (patch: Partial<GlobalSettings>) => {
      settings = { ...settings, ...patch }
    }
  }
}

// A quota stop moves the host only when it ended after this floor, so the floor is what keeps a
// stop from before a person's pick from overriding that pick.
it('a person moving the Claude host account (pick, remove) dismisses earlier quota stops; an automatic switch or a failed pick does not', async () => {
  const store = settingsStore({
    claudeManagedAccounts: [
      { ...saved('a'), managedAuthPath: '', authMethod: 'subscription-oauth' }
    ],
    activeClaudeManagedAccountId: 'a',
    activeClaudeManagedAccountIdsByRuntime: { host: 'a', wsl: {} }
  })
  const syncForCurrentSelection = vi.fn(async () => {})
  const service = new ClaudeAccountService(
    store,
    {
      evictInactiveClaudeCache: () => {},
      refreshForClaudeAccountChange: async () => createEmptyRateLimitState()
    },
    {
      router: {
        accountHome: (id: string) => `/unused/${id}`,
        userConfigDir: () => '/unused/personal',
        systemDefaultHome: () => '/unused/personal',
        copiedLoginIntoSystemDefault: () => false,
        coveredBySystemDefault: () => true
      },
      syncForCurrentSelection,
      publishAll: async () => {},
      prepareAccountFolder: vi.fn(),
      removeAccountFolder: vi.fn(),
      getRuntimeConfigDir: () => '/unused'
    }
  )
  const floor = () => automaticAccountSwitchAfter(store.getSettings(), 'claude')
  const clock = vi.spyOn(Date, 'now')

  clock.mockReturnValue(1_000)
  await service.selectAccount(null)
  expect(floor()).toBe(1_000)

  clock.mockReturnValue(2_000)
  await vi.waitFor(() => expect(service.accountMutationIdle()).toBe(true))
  await service.selectHostAccountIfIdle('a', () => {})
  expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime?.host).toBe('a')
  expect(floor()).toBe(1_000)

  clock.mockReturnValue(3_000)
  syncForCurrentSelection.mockRejectedValueOnce(new Error('publish failed'))
  await expect(service.selectAccount(null)).rejects.toThrow('publish failed')
  expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime?.host).toBe('a')
  expect(floor()).toBe(1_000)

  clock.mockReturnValue(4_000)
  await service.selectAccount('a')
  expect(floor()).toBe(1_000)
  await service.selectAccount(null)
  expect(floor()).toBe(4_000)

  clock.mockReturnValue(5_000)
  await vi.waitFor(() => expect(service.accountMutationIdle()).toBe(true))
  await service.selectHostAccountIfIdle('a', () => {})
  await service.removeAccount('a')
  expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime?.host).toBeNull()
  expect(floor()).toBe(5_000)
  expect(automaticAccountSwitchAfter(store.getSettings(), 'codex')).toBe(0)
})

it('a person moving the Codex host account dismisses earlier quota stops', async () => {
  const store = settingsStore({
    codexManagedAccounts: [{ ...saved('a'), managedHomePath: '/unused/a' }],
    activeCodexManagedAccountId: 'a',
    activeCodexManagedAccountIdsByRuntime: { host: 'a', wsl: {} }
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selecting System default reaches only these members of its services.
  const service = new CodexAccountService(
    store as unknown as ConstructorParameters<typeof CodexAccountService>[0],
    { refreshForCodexAccountChange: async () => {} } as unknown as ConstructorParameters<
      typeof CodexAccountService
    >[1],
    { syncForCurrentSelection: () => {} } as unknown as ConstructorParameters<
      typeof CodexAccountService
    >[2]
  )
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000)
  await service.selectAccount(null)
  expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.host).toBeNull()
  expect(automaticAccountSwitchAfter(store.getSettings(), 'codex')).toBe(1_000)

  clock.mockReturnValue(2_000)
  await service.selectAccount(null)
  expect(automaticAccountSwitchAfter(store.getSettings(), 'codex')).toBe(1_000)
  expect(automaticAccountSwitchAfter(store.getSettings(), 'claude')).toBe(0)
})
