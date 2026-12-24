// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

const mocks = vi.hoisted(() => {
  let resolveWrite: (() => void) | null = null
  let activeLocalAccountId: string | null = 'acct-a'
  return {
    consume: vi.fn(async () => 'reset' as const),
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
  const getState = () => ({
    settings: {
      skipCodexRateLimitResetConfirm: false,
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

  it('gates canRedeemReset on an exhausted window (including 99.6% rounding to 100%)', () => {
    const { result, rerender } = renderHook(
      ({ limits }) => useCodexResetAction(limits, null, null, true),
      { initialProps: { limits: codex(2, 42) } }
    )
    expect(result.current.canRedeemReset).toBe(false)

    rerender({ limits: codex(2, 99.6) })
    expect(result.current.canRedeemReset).toBe(true)

    rerender({ limits: codex(2, 99.4) })
    expect(result.current.canRedeemReset).toBe(false)
  })

  it('does not spend after a refresh empties the offer behind an open confirmation', async () => {
    const { result, rerender } = renderHook(
      ({ limits }) => useCodexResetAction(limits, null, null, true),
      { initialProps: { limits: codex(1) } }
    )
    act(() => result.current.handleResetMenuSelect())
    expect(result.current.resetConfirmOpen).toBe(true)

    rerender({ limits: codex(0) })
    expect(result.current.resetConfirmOpen).toBe(false)
    await act(() => result.current.handleConfirmReset())
    expect(mocks.consume).not.toHaveBeenCalled()
  })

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

  it('still spends a confirmed reset while the offer is unchanged', async () => {
    const { result } = renderHook(() => useCodexResetAction(codex(1), null, null, true))
    act(() => result.current.handleResetMenuSelect())
    await act(() => result.current.handleConfirmReset())
    expect(mocks.consume).toHaveBeenCalledOnce()
  })

  it('surfaces a failed spend as retryable without re-confirming and clears on offer change', async () => {
    mocks.consume.mockRejectedValueOnce(new Error('network down'))
    const { result, rerender } = renderHook(
      ({ limits }) => useCodexResetAction(limits, null, null, true),
      { initialProps: { limits: codex(2) } }
    )
    act(() => result.current.handleResetMenuSelect())
    await act(() => result.current.handleConfirmReset())
    expect(result.current.resetFailed).toBe(true)
    expect(result.current.resetConfirmOpen).toBe(false)

    // Retry re-invokes spend directly without reopening confirmation.
    await act(async () => {
      result.current.handleResetMenuSelect()
      await Promise.resolve()
    })
    expect(result.current.resetConfirmOpen).toBe(false)
    expect(mocks.consume).toHaveBeenCalledTimes(2)
    expect(result.current.resetFailed).toBe(false)

    mocks.consume.mockRejectedValueOnce(new Error('network down'))
    act(() => result.current.handleResetMenuSelect())
    await act(() => result.current.handleConfirmReset())
    expect(result.current.resetFailed).toBe(true)
    rerender({ limits: codex(1) })
    expect(result.current.resetFailed).toBe(false)
  })

  it('clears resetFailed and requires confirmation when switching to another account with the same offer', async () => {
    mocks.consume.mockRejectedValueOnce(new Error('network down'))
    const { result, rerender } = renderHook(
      ({ limits }) => useCodexResetAction(limits, null, null, true),
      { initialProps: { limits: codex(1) } }
    )
    act(() => result.current.handleResetMenuSelect())
    await act(() => result.current.handleConfirmReset())
    expect(result.current.resetFailed).toBe(true)

    // Switch to another account whose offer count/expiry match exactly.
    mocks.activeLocalAccountId = 'acct-b'
    rerender({ limits: codex(1) })
    expect(result.current.resetFailed).toBe(false)
    act(() => result.current.handleResetMenuSelect())
    expect(result.current.resetConfirmOpen).toBe(true)
    expect(mocks.consume).toHaveBeenCalledTimes(1)
  })

  it('does not skip confirmation on a remote refusal when no unanswered attempt key was kept', async () => {
    mocks.consumeHost.mockRejectedValueOnce(new Error('host rejected'))
    mocks.hasUnansweredHost = false
    const { result } = renderHook(() => useCodexResetAction(codex(1), 'env-1', null, true))
    act(() => result.current.handleResetMenuSelect())
    await act(() => result.current.handleConfirmReset())
    // Final refusal retained no idempotency key, so resetFailed stays false and retry re-confirms.
    expect(result.current.resetFailed).toBe(false)
    expect(mocks.consumeHost).toHaveBeenCalledTimes(1)

    act(() => result.current.handleResetMenuSelect())
    expect(result.current.resetConfirmOpen).toBe(true)
    expect(mocks.consumeHost).toHaveBeenCalledTimes(1)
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
