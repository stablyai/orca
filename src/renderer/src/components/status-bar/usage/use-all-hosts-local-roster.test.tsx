// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { AppState } from '../../../store/types'
import type { ClaudeRateLimitAccountsState } from '../../../../../shared/agent-accounts/managed-account-types'

const mocks = vi.hoisted<{ state: Pick<AppState, 'settings'> | null }>(() => ({ state: null }))
vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: (_key: 'settings', select: (settings: AppState['settings']) => unknown) =>
    select(mocks.state!.settings)
}))
const { useAllHostsLocalRoster } = await import('./use-all-hosts-local-roster')
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
const empty = () => ({
  accounts: [],
  activeAccountId: null,
  activeAccountIdsByRuntime: { host: null, wsl: {} }
})
beforeEach(() => {
  mocks.state = { settings: getDefaultSettings('/home/example') }
  Object.assign(window, {
    api: {
      claudeAccounts: { list: vi.fn().mockResolvedValue(empty()) },
      codexAccounts: { list: vi.fn().mockResolvedValue(empty()) }
    }
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('does not revive a previous roster when settings return to its key', async () => {
  const account = {
    id: 'a',
    email: 'a@example.com',
    displayName: 'Old',
    authMethod: 'subscription-oauth' as const,
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
  const oldRoster = {
    ...empty(),
    accounts: [account],
    activeAccountId: 'a',
    activeAccountIdsByRuntime: { host: 'a', wsl: {} }
  }
  const previousRead = deferred<ClaudeRateLimitAccountsState>()
  const currentRead = deferred<ClaudeRateLimitAccountsState>()
  window.api.claudeAccounts.list = vi
    .fn()
    .mockResolvedValueOnce(oldRoster)
    .mockReturnValueOnce(previousRead.promise)
    .mockReturnValueOnce(currentRead.promise)
  mocks.state!.settings = { ...mocks.state!.settings!, activeClaudeManagedAccountId: 'a' }
  const view = renderHook(() => useAllHostsLocalRoster())
  await waitFor(() => expect(view.result.current.localAccounts?.claude.activeAccountId).toBe('a'))
  mocks.state!.settings = { ...mocks.state!.settings!, activeClaudeManagedAccountId: 'b' }
  view.rerender()
  expect(view.result.current.localAccounts).toBeNull()
  expect(view.result.current.localRosterPending).toBe(true)
  mocks.state!.settings = { ...mocks.state!.settings!, activeClaudeManagedAccountId: 'a' }
  view.rerender()
  expect(view.result.current.localAccounts).toBeNull()
  expect(view.result.current.localRosterPending).toBe(true)
  await act(async () => {
    previousRead.resolve({
      ...oldRoster,
      accounts: [{ ...account, id: 'b', email: 'b@example.com' }],
      activeAccountId: 'b',
      activeAccountIdsByRuntime: { host: 'b', wsl: {} }
    })
    await previousRead.promise
  })
  expect(view.result.current.localAccounts).toBeNull()
  expect(view.result.current.localRosterPending).toBe(true)
  await act(async () => {
    currentRead.resolve({
      ...oldRoster,
      accounts: [{ ...account, displayName: 'Current' }]
    })
    await currentRead.promise
  })
  expect(view.result.current.localAccounts?.claude.accounts[0].displayName).toBe('Current')
  expect(view.result.current.localRosterPending).toBe(false)
})
