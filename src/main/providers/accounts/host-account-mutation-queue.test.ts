import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { createEmptyRateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { automaticAccountSwitchAfter } from '../../../shared/settings/host-owned-settings'
import { ClaudeAccountService } from '../../claude-accounts/service'
import { HostAccountMutationQueue } from './host-account-mutation-queue'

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
        coveredBySystemDefault: () => true,
        userHome: '/unused',
        systemDefaultLoginAsync: async () => null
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

it('the queue dismisses earlier quota stops only for a person change that leaves the host on another account', async () => {
  const store = settingsStore({
    activeCodexManagedAccountId: 'a',
    activeCodexManagedAccountIdsByRuntime: { host: 'a', wsl: {} }
  })
  const queue = new HostAccountMutationQueue('codex', store)
  const moveHostTo = (host: string | null) =>
    store.updateSettings({
      activeCodexManagedAccountId: host,
      activeCodexManagedAccountIdsByRuntime: { host, wsl: {} }
    })
  const floor = () => automaticAccountSwitchAfter(store.getSettings(), 'codex')
  const clock = vi.spyOn(Date, 'now')

  clock.mockReturnValue(1_000)
  await queue.automaticSwitchIfIdle(async () => moveHostTo('b'))
  expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.host).toBe('b')
  expect(floor()).toBe(0)

  clock.mockReturnValue(2_000)
  await queue.person(async () => {})
  await expect(
    queue.person(async () => {
      moveHostTo('a')
      moveHostTo('b')
      throw new Error('restored')
    })
  ).rejects.toThrow('restored')
  expect(floor()).toBe(0)

  // The automatic select stands down while a person's change is queued, and after it the stop is dismissed.
  let finishPick = () => {}
  const pick = queue.person(async () => {
    await new Promise<void>((resolve) => {
      finishPick = resolve
    })
    moveHostTo('a')
  })
  expect(await queue.automaticSwitchIfIdle(async () => moveHostTo('c'))).toBeUndefined()
  clock.mockReturnValue(3_000)
  finishPick()
  await pick
  expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.host).toBe('a')
  expect(floor()).toBe(3_000)

  clock.mockReturnValue(4_000)
  await expect(
    queue.person(async () => {
      moveHostTo(null)
      throw new Error('moved, then failed')
    })
  ).rejects.toThrow('moved, then failed')
  expect(floor()).toBe(4_000)
  expect(automaticAccountSwitchAfter(store.getSettings(), 'claude')).toBe(0)
})

it("a person's pick clears the limit mark on the account they picked, and only that", async () => {
  const store = settingsStore({
    activeClaudeManagedAccountId: 'a',
    activeClaudeManagedAccountIdsByRuntime: { host: 'a', wsl: {} },
    accountCooldowns: { claude: { b: 9_000, c: 9_000, 'claude-system-default': 9_000 } }
  })
  const update = vi.spyOn(store, 'updateSettings')
  let coveredRead: () => boolean = () => false
  const queue = new HostAccountMutationQueue('claude', store, (id) => id === 'd' || coveredRead())
  const pick = (host: string | null) =>
    queue.person(async () => {
      store.updateSettings({
        activeClaudeManagedAccountId: host,
        activeClaudeManagedAccountIdsByRuntime: { host, wsl: {} }
      })
      return host
    })
  const marks = () => Object.keys(store.getSettings().accountCooldowns?.claude ?? {})

  await pick('b')
  expect(marks()).toEqual(['c', 'claude-system-default'])

  // An account with no mark leaves the saved marks out of the update.
  update.mockClear()
  await pick('a')
  expect(update.mock.calls.some(([patch]) => 'accountCooldowns' in patch)).toBe(false)

  // A failing login read neither clears a mark nor replaces the committed pick's result.
  coveredRead = () => {
    throw new Error('login read failed')
  }
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await expect(pick('c')).resolves.toBe('c')
  expect(marks()).toEqual(['c', 'claude-system-default'])
  warn.mockRestore()
  coveredRead = () => false

  // An account running on the System default login holds its mark under that key.
  await pick('d')
  expect(marks()).toEqual(['c'])
})
