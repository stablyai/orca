import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { createEmptyRateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { automaticAccountSwitchAfter } from '../../../shared/settings/host-owned-settings'
import { ClaudeAccountService } from '../../claude-accounts/service'
import { CodexAccountSelection } from '../../codex-accounts/account-management/codex-account-selection'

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
it('a person picking the Claude host account dismisses earlier quota stops; an automatic switch or a failed pick does not', async () => {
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
  expect(automaticAccountSwitchAfter(store.getSettings(), 'codex')).toBe(0)
})

it('a person picking the Codex host account dismisses earlier quota stops; an automatic switch does not', async () => {
  const store = settingsStore({
    codexManagedAccounts: [{ ...saved('a'), managedHomePath: '/unused/a' }],
    activeCodexManagedAccountId: 'a',
    activeCodexManagedAccountIdsByRuntime: { host: 'a', wsl: {} }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: select reaches only these members of its services.
  const selection = new CodexAccountSelection({
    store,
    rateLimits: { refreshForCodexAccountChange: async () => {} },
    runtimeHome: { syncForCurrentSelection: () => {} },
    configMirror: { safeSyncToManagedHomes: async () => {} },
    lifecycle: {},
    resolveSystemDefault: async () => ({}),
    readIdentityFromHostHome: () => ({ email: 'a@example.test', providerAccountId: null })
  } as unknown as ConstructorParameters<typeof CodexAccountSelection>[0])
  const floor = () => automaticAccountSwitchAfter(store.getSettings(), 'codex')
  const clock = vi.spyOn(Date, 'now')

  clock.mockReturnValue(1_000)
  await selection.select(null)
  expect(floor()).toBe(1_000)

  clock.mockReturnValue(2_000)
  await selection.select('a', { runtime: 'host' }, () => {})
  expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.host).toBe('a')
  expect(floor()).toBe(1_000)

  clock.mockReturnValue(3_000)
  await selection.select('a')
  expect(floor()).toBe(1_000)
  await selection.select(null)
  expect(floor()).toBe(3_000)
  expect(automaticAccountSwitchAfter(store.getSettings(), 'claude')).toBe(0)
})
