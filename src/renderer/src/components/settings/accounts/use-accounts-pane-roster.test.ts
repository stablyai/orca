// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProviderAccountsClientModule from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState,
  type ProviderAccountsSnapshot
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAccountsPaneRoster } from './use-accounts-pane-roster'

const { watchProviderAccountsMock } = vi.hoisted(() => ({ watchProviderAccountsMock: vi.fn() }))

vi.mock(
  '@/runtime/provider-accounts/observations/runtime-provider-accounts-client',
  async (importOriginal) => ({
    ...(await importOriginal<typeof ProviderAccountsClientModule>()),
    watchProviderAccounts: watchProviderAccountsMock
  })
)

const snapshotHandlers: ((snapshot: ProviderAccountsSnapshot) => void)[] = []

function snapshot(
  email: string,
  failedProviders?: ProviderAccountsSnapshot['failedProviders']
): ProviderAccountsSnapshot {
  return {
    claude: {
      accounts: [
        {
          id: email,
          email,
          authMethod: 'subscription-oauth',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ],
      activeAccountId: email,
      activeAccountIdsByRuntime: { host: email, wsl: {} }
    },
    codex: emptyCodexAccountsState(),
    rateLimits: null,
    failedProviders
  }
}

describe('useAccountsPaneRoster owner scoping', () => {
  beforeEach(() => {
    snapshotHandlers.length = 0
    watchProviderAccountsMock.mockReset()
    watchProviderAccountsMock.mockImplementation(
      (
        _owner: RuntimeClientTarget,
        handlers: { onSnapshot: (value: ProviderAccountsSnapshot) => void }
      ) => {
        snapshotHandlers.push(handlers.onSnapshot)
        return { close: vi.fn() }
      }
    )
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('hides a previous owner roster until the new owner loads and retains same-owner data on failure', () => {
    const initialProps: { owner: string | null } = { owner: 'remote-owner' }
    const { result, rerender } = renderHook(({ owner }) => useAccountsPaneRoster(owner), {
      initialProps
    })

    act(() => snapshotHandlers[0](snapshot('remote@example.test')))
    expect(result.current.claudeAccountsLoaded).toBe(true)
    expect(result.current.ownerClaudeAccounts.accounts.map((account) => account.email)).toEqual([
      'remote@example.test'
    ])

    act(() => snapshotHandlers[0](snapshot('ignored@example.test', ['claude'])))
    expect(result.current.claudeAccountsLoaded).toBe(true)
    expect(result.current.ownerClaudeAccounts.accounts.map((account) => account.email)).toEqual([
      'remote@example.test'
    ])

    rerender({ owner: null })
    expect(result.current.claudeAccountsLoaded).toBe(false)
    expect(result.current.ownerClaudeAccounts).toEqual(emptyClaudeAccountsState())

    act(() => snapshotHandlers[1](snapshot('ignored-local@example.test', ['claude'])))
    expect(result.current.claudeAccountsLoaded).toBe(false)
    expect(result.current.ownerClaudeAccounts).toEqual(emptyClaudeAccountsState())

    act(() => snapshotHandlers[1](snapshot('local@example.test')))
    expect(result.current.claudeAccountsLoaded).toBe(true)
    expect(result.current.ownerClaudeAccounts.accounts.map((account) => account.email)).toEqual([
      'local@example.test'
    ])
  })

  it('does not reuse the previous loaded flag after a current-owner account update', () => {
    const initialProps: { owner: string | null } = { owner: 'remote-owner' }
    const { result, rerender } = renderHook(({ owner }) => useAccountsPaneRoster(owner), {
      initialProps
    })

    act(() => snapshotHandlers[0](snapshot('remote@example.test')))
    rerender({ owner: null })
    act(() => result.current.setClaudeAccounts(snapshot('local@example.test').claude))

    expect(result.current.claudeAccountsLoaded).toBe(false)
    expect(result.current.ownerClaudeAccounts.accounts.map((account) => account.email)).toEqual([
      'local@example.test'
    ])
  })
})
