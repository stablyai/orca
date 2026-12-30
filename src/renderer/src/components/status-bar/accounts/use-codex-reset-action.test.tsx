// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { buildCodexResetOfferRevision } from '#shared/agent-accounts/codex/codex-reset-credit-scope'

const mocks = vi.hoisted(() => {
  let resolveWrite: (() => void) | null = null
  let activeLocalAccountId: string | null = 'acct-a'
  return {
    consume: vi.fn(async (_shown: unknown) => 'reset' as const),
    consumeHost: vi.fn(async () => {}),
    hasUnansweredHost: false,
    get activeLocalAccountId() {
      return activeLocalAccountId
    },
    set activeLocalAccountId(value: string | null) {
      activeLocalAccountId = value
    },
    updateSettings: vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveWrite = resolve
        })
    ),
    finishWrite: () => resolveWrite?.()
  }
})

vi.mock('../../../store/index', () => {
  const codexManagedAccounts = ['acct-a', 'acct-b'].map((id) => ({ id, updatedAt: 1 }))
  const getState = () => ({
    settings: {
      skipCodexRateLimitResetConfirm: false,
      codexManagedAccounts,
      activeCodexManagedAccountId: mocks.activeLocalAccountId,
      activeCodexManagedAccountIdsByRuntime: { host: mocks.activeLocalAccountId, wsl: {} }
    },
    updateSettings: mocks.updateSettings,
    consumeCodexRateLimitResetCredit: mocks.consume,
    rateLimits: { codexTarget: { runtime: 'host' } }
  })
  const useAppStore = (selector: (s: ReturnType<typeof getState>) => unknown) =>
    selector(getState())
  useAppStore.getState = getState
  useAppStore.subscribe = () => () => {}
  return { useAppStore }
})
vi.mock('@/runtime/provider-accounts/usage/runtime-codex-reset-credit-client', () => ({
  consumeHostCodexResetCredit: mocks.consumeHost,
  hasUnansweredHostCodexReset: () => mocks.hasUnansweredHost,
  hostSupportsCodexResetCredit: async () => true
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))

const { useCodexResetAction } = await import('./use-codex-reset-action')

function codex(availableCount: number, usedPercent = 100): ProviderRateLimits {
  return {
    provider: 'codex',
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'ok',
    rateLimitResetCredits: { availableCount, nextExpiresAt: 2_000_000_000_000 }
  }
}

describe('useCodexResetAction', () => {
  beforeEach(() => {
    mocks.consume.mockClear()
    mocks.consumeHost.mockClear()
    mocks.updateSettings.mockClear()
    mocks.activeLocalAccountId = 'acct-a'
    mocks.hasUnansweredHost = false
  })
  afterEach(cleanup)

  it('rechecks the offer after the preference write finishes', async () => {
    const { result, rerender } = renderHook(
      ({ limits }) => useCodexResetAction(limits, null, null, true),
      { initialProps: { limits: codex(1) } }
    )
    act(() => result.current.handleResetMenuSelect())
    act(() => result.current.setSkipFutureResetConfirm(true))
    let confirm: Promise<void> = Promise.resolve()
    act(() => {
      confirm = result.current.handleConfirmReset()
    })
    rerender({ limits: codex(0) })
    await act(async () => {
      mocks.finishWrite()
      await confirm
    })
    expect(mocks.updateSettings).toHaveBeenCalledOnce()
    expect(mocks.consume).not.toHaveBeenCalled()
  })

  it('spends for the shown account with its latest reading', async () => {
    const { result, rerender } = renderHook(
      ({ limits }) => useCodexResetAction(limits, null, null, true),
      { initialProps: { limits: codex(1) } }
    )
    act(() => result.current.handleResetMenuSelect())
    act(() => result.current.setSkipFutureResetConfirm(true))
    let confirm: Promise<void> = Promise.resolve()
    act(() => {
      confirm = result.current.handleConfirmReset()
    })
    const refreshed = { ...codex(1), updatedAt: 2 }
    rerender({ limits: refreshed })
    await act(async () => {
      mocks.finishWrite()
      await confirm
    })
    expect(mocks.consume).toHaveBeenCalledExactlyOnceWith({
      target: { runtime: 'host', wslDistro: null },
      accountId: 'acct-a',
      accountRevision: 1,
      offerRevision: buildCodexResetOfferRevision(refreshed)
    })
  })

  it('ignores a late reset failure after switching accounts and keeps confirmation on System default', async () => {
    const pending = Promise.withResolvers<'reset'>()
    mocks.consume.mockReturnValueOnce(pending.promise)

    const { result, rerender } = renderHook(
      ({ limits }) => useCodexResetAction(limits, null, null, true),
      { initialProps: { limits: codex(2) } }
    )

    act(() => result.current.handleResetMenuSelect())
    let confirmPromise!: Promise<void>
    act(() => {
      confirmPromise = result.current.handleConfirmReset()
    })

    // Switch to account B before account A's spend settles with an error.
    mocks.activeLocalAccountId = 'acct-b'
    rerender({ limits: codex(2) })

    await act(async () => {
      pending.reject(new Error('account A failed'))
      await confirmPromise
    })

    expect(result.current.resetFailed).toBe(false)
    act(() => result.current.handleResetMenuSelect())
    expect(result.current.resetConfirmOpen).toBe(true)
    expect(mocks.consume).toHaveBeenCalledTimes(1)

    // System default retains no ledger key, so failure must not show Retry or skip confirmation.
    mocks.activeLocalAccountId = null
    mocks.consume.mockRejectedValueOnce(new Error('network down'))
    rerender({ limits: codex(2) })
    act(() => result.current.handleResetMenuSelect())
    await act(() => result.current.handleConfirmReset())
    expect(result.current.resetFailed).toBe(false)
  })
})
