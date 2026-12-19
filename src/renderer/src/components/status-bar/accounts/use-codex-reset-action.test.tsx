// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  CodexRateLimitResetOutcome,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { HostCodexResetCreditResult } from '@/runtime/provider-accounts/usage/runtime-codex-reset-credit-client'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import {
  isCodexResetAttemptScopeCurrent,
  recordCodexResetSurfaceScope
} from './codex-reset-attempt-scope'

const mocks = vi.hoisted(() => {
  let resolveWrite: (() => void) | null = null
  let activeLocalAccountId: string | null = 'acct-a'
  let unansweredHostAccountId: string | null = null
  return {
    consume: vi.fn<() => Promise<CodexRateLimitResetOutcome>>(async () => 'reset'),
    consumeHost: vi.fn<() => Promise<HostCodexResetCreditResult>>(async () => null),
    toastSuccess: vi.fn(),
    toastInfo: vi.fn(),
    toastError: vi.fn(),
    hasUnansweredHost: false,
    get unansweredHostAccountId() {
      return unansweredHostAccountId
    },
    set unansweredHostAccountId(value: string | null) {
      unansweredHostAccountId = value
    },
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
  getUnansweredHostCodexResetAccountId: () => mocks.unansweredHostAccountId,
  hasUnansweredHostCodexReset: () => mocks.hasUnansweredHost,
  hostSupportsCodexResetCredit: async () => true
}))
vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    info: mocks.toastInfo,
    error: mocks.toastError
  }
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

function hostSnapshotFor(
  activeAccountId: string,
  limits: ProviderRateLimits
): ProviderAccountsSnapshot {
  return {
    claude: {
      accounts: [],
      activeAccountId: null,
      activeAccountIdsByRuntime: { host: null, wsl: {} }
    },
    codex: {
      accounts: [],
      activeAccountId,
      activeAccountIdsByRuntime: { host: activeAccountId, wsl: {} }
    },
    rateLimits: createEmptyRateLimitState({ codex: limits })
  }
}

describe('useCodexResetAction', () => {
  beforeEach(() => {
    mocks.consume.mockClear()
    mocks.consumeHost.mockClear()
    mocks.toastSuccess.mockClear()
    mocks.toastInfo.mockClear()
    mocks.toastError.mockClear()
    mocks.updateSettings.mockClear()
    mocks.activeLocalAccountId = 'acct-a'
    mocks.hasUnansweredHost = false
    mocks.unansweredHostAccountId = null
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

  it('shows success, no-op, and error feedback for local and remote Codex reset outcomes', async () => {
    const initialProps: { limits: ProviderRateLimits; hostId: string | null } = {
      limits: codex(1),
      hostId: null
    }
    const { result, rerender } = renderHook(
      ({ limits, hostId }) => useCodexResetAction(limits, hostId, null, true),
      { initialProps }
    )

    act(() => result.current.handleResetMenuSelect())
    await act(() => result.current.handleConfirmReset())
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Codex limits were reset.')

    for (const [outcome, expected] of [
      ['nothingToReset', 'Nothing to reset right now.'],
      ['noCredit', 'No Codex reset credit is left on this account.'],
      ['alreadyRedeemed', 'That reset credit was already used.']
    ] as const) {
      mocks.toastInfo.mockClear()
      mocks.consume.mockResolvedValueOnce(outcome)
      act(() => result.current.handleResetMenuSelect())
      await act(() => result.current.handleConfirmReset())
      expect(mocks.toastInfo).toHaveBeenCalledWith(expected)
    }

    mocks.toastError.mockClear()
    mocks.activeLocalAccountId = null
    mocks.consume.mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'rateLimits:consumeCodexResetCredit': Error: Codex reset failed: HTTP 503"
      )
    )
    act(() => result.current.handleResetMenuSelect())
    await act(() => result.current.handleConfirmReset())
    expect(result.current.resetFailed).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledWith('Codex limits couldn’t be reset. Try again.', {
      description: 'Codex reset failed: HTTP 503'
    })

    mocks.toastInfo.mockClear()
    mocks.toastError.mockClear()
    mocks.consumeHost.mockResolvedValueOnce({ outcome: 'noCredit' })
    rerender({ limits: codex(1), hostId: 'env-1' })
    act(() => result.current.handleResetMenuSelect())
    await act(() => result.current.handleConfirmReset())
    expect(mocks.toastInfo).toHaveBeenCalledWith('No Codex reset credit is left on this account.')

    mocks.consumeHost.mockResolvedValueOnce({ rejectedBeforeProvider: true })
    act(() => result.current.handleResetMenuSelect())
    await act(() => result.current.handleConfirmReset())
    expect(result.current.resetFailed).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledWith('Codex limits couldn’t be reset. Try again.')

    mocks.toastError.mockClear()
    mocks.consumeHost.mockResolvedValueOnce(null)
    act(() => result.current.handleResetMenuSelect())
    await act(() => result.current.handleConfirmReset())
    expect(result.current.resetFailed).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledWith('Codex limits couldn’t be reset. Try again.')

    mocks.toastError.mockClear()
    mocks.consumeHost.mockRejectedValueOnce(new Error('host rejected'))
    act(() => result.current.handleResetMenuSelect())
    await act(() => result.current.handleConfirmReset())
    expect(result.current.resetFailed).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledWith('Codex limits couldn’t be reset. Try again.', {
      description: 'host rejected'
    })
  })

  it('suppresses stale unlabeled toast after switching host or account while mounted, but still notifies on unmount or offer drop', async () => {
    const initialLimits = codex(1)
    const switchPending = Promise.withResolvers<HostCodexResetCreditResult>()
    mocks.consumeHost.mockReturnValueOnce(switchPending.promise)
    const { result, rerender, unmount } = renderHook(
      ({ limits, hostId, snapshot }) => useCodexResetAction(limits, hostId, snapshot, true),
      {
        initialProps: {
          limits: initialLimits,
          hostId: 'env-1',
          snapshot: hostSnapshotFor('acct-a', initialLimits)
        }
      }
    )

    act(() => result.current.handleResetMenuSelect())
    let pendingRun!: Promise<void>
    act(() => {
      pendingRun = result.current.handleConfirmReset()
    })
    rerender({
      limits: initialLimits,
      hostId: 'env-1',
      snapshot: hostSnapshotFor('acct-b', initialLimits)
    })
    await act(async () => {
      switchPending.resolve({ outcome: 'reset' })
      await pendingRun
    })
    expect(mocks.toastSuccess).not.toHaveBeenCalled()

    // Same account switching availableCount 1 -> 0 still shows completion toast.
    const dropPending = Promise.withResolvers<HostCodexResetCreditResult>()
    mocks.consumeHost.mockReturnValueOnce(dropPending.promise)
    rerender({
      limits: initialLimits,
      hostId: 'env-1',
      snapshot: hostSnapshotFor('acct-b', initialLimits)
    })
    act(() => result.current.handleResetMenuSelect())
    act(() => {
      pendingRun = result.current.handleConfirmReset()
    })
    const emptyLimits = codex(0)
    rerender({
      limits: emptyLimits,
      hostId: 'env-1',
      snapshot: hostSnapshotFor('acct-b', emptyLimits)
    })
    await act(async () => {
      dropPending.resolve({ outcome: 'reset' })
      await pendingRun
    })
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1)

    // Unmounting mid-reset (closing the menu popover) still shows completion toast.
    const unmountPending = Promise.withResolvers<HostCodexResetCreditResult>()
    mocks.consumeHost.mockReturnValueOnce(unmountPending.promise)
    rerender({
      limits: initialLimits,
      hostId: 'env-1',
      snapshot: hostSnapshotFor('acct-b', initialLimits)
    })
    act(() => result.current.handleResetMenuSelect())
    act(() => {
      pendingRun = result.current.handleConfirmReset()
    })
    unmount()
    await act(async () => {
      unmountPending.resolve({ outcome: 'reset' })
      await pendingRun
    })
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(2)
  })

  it('keeps local reset success toast when refresh error drops readingAccount, but suppresses after account switch', async () => {
    const initialLimits: ProviderRateLimits = {
      ...codex(1),
      usageMetadata: {
        readingAccount: { accountId: 'acct-a', runtime: 'host', wslDistro: null }
      }
    }
    const refreshErrorLimits: ProviderRateLimits = {
      ...codex(0),
      status: 'error',
      error: 'Sign in again',
      usageMetadata: { failureKind: 'missing-credentials' }
    }
    const pendingReset = Promise.withResolvers<CodexRateLimitResetOutcome>()
    mocks.consume.mockReturnValueOnce(pendingReset.promise)
    const { result, rerender } = renderHook(
      ({ limits }) => useCodexResetAction(limits, null, null, true),
      { initialProps: { limits: initialLimits } }
    )

    act(() => result.current.handleResetMenuSelect())
    let pendingRun!: Promise<void>
    act(() => {
      pendingRun = result.current.handleConfirmReset()
    })
    rerender({ limits: refreshErrorLimits })
    await act(async () => {
      pendingReset.resolve('reset')
      await pendingRun
    })
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Codex limits were reset.')

    mocks.toastSuccess.mockClear()
    const switchedReset = Promise.withResolvers<CodexRateLimitResetOutcome>()
    mocks.consume.mockReturnValueOnce(switchedReset.promise)
    rerender({ limits: initialLimits })
    act(() => result.current.handleResetMenuSelect())
    act(() => {
      pendingRun = result.current.handleConfirmReset()
    })
    mocks.activeLocalAccountId = 'acct-b'
    rerender({ limits: { ...initialLimits } })
    await act(async () => {
      switchedReset.resolve('reset')
      await pendingRun
    })
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  it('suppresses stale toast on mounted host switch and keyed host-switch remount', async () => {
    const initialLimits = codex(1)
    const mountedHostPending = Promise.withResolvers<HostCodexResetCreditResult>()
    mocks.consumeHost.mockReturnValueOnce(mountedHostPending.promise)
    const mounted = renderHook(
      ({ limits, hostId, snapshot }) => useCodexResetAction(limits, hostId, snapshot, true),
      {
        initialProps: {
          limits: initialLimits,
          hostId: 'env-1',
          snapshot: hostSnapshotFor('acct-a', initialLimits)
        }
      }
    )

    act(() => mounted.result.current.handleResetMenuSelect())
    let pendingRun!: Promise<void>
    act(() => {
      pendingRun = mounted.result.current.handleConfirmReset()
    })
    mounted.rerender({
      limits: initialLimits,
      hostId: 'env-2',
      snapshot: hostSnapshotFor('acct-a', initialLimits)
    })
    await act(async () => {
      mountedHostPending.resolve({ outcome: 'reset', accountId: 'acct-a' })
      await pendingRun
    })
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    mounted.unmount()

    // Keyed remount: env-1 unmounts and a fresh instance mounts for env-2 before env-1 settles.
    const remountPending = Promise.withResolvers<HostCodexResetCreditResult>()
    mocks.consumeHost.mockReturnValueOnce(remountPending.promise)
    const oldHost = renderHook(() =>
      useCodexResetAction(initialLimits, 'env-1', hostSnapshotFor('acct-a', initialLimits), true)
    )
    act(() => oldHost.result.current.handleResetMenuSelect())
    act(() => {
      pendingRun = oldHost.result.current.handleConfirmReset()
    })
    oldHost.unmount()
    const newHost = renderHook(() =>
      useCodexResetAction(initialLimits, 'env-2', hostSnapshotFor('acct-b', initialLimits), true)
    )
    await act(async () => {
      remountPending.resolve({ outcome: 'reset', accountId: 'acct-a' })
      await pendingRun
    })
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    newHost.unmount()
  })

  it('suppresses stale local toast after menu close when the active local account changes', async () => {
    const pendingReset = Promise.withResolvers<CodexRateLimitResetOutcome>()
    mocks.consume.mockReturnValueOnce(pendingReset.promise)
    const { result, unmount } = renderHook(() => useCodexResetAction(codex(1), null, null, true))

    act(() => result.current.handleResetMenuSelect())
    let pendingRun!: Promise<void>
    act(() => {
      pendingRun = result.current.handleConfirmReset()
    })
    unmount()
    mocks.activeLocalAccountId = 'acct-b'
    await act(async () => {
      pendingReset.resolve('reset')
      await pendingRun
    })
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  it('suppresses toast when a replayed unanswered host attempt belongs to a different account', async () => {
    const initialLimits = codex(1)
    mocks.hasUnansweredHost = true
    mocks.unansweredHostAccountId = 'acct-a'
    const retainedPending = Promise.withResolvers<HostCodexResetCreditResult>()
    mocks.consumeHost.mockReturnValueOnce(retainedPending.promise)
    const { result } = renderHook(() =>
      useCodexResetAction(initialLimits, 'env-1', hostSnapshotFor('acct-b', initialLimits), true)
    )

    act(() => result.current.handleResetMenuSelect())
    let pendingRun!: Promise<void>
    act(() => {
      pendingRun = result.current.handleConfirmReset()
    })
    await act(async () => {
      retainedPending.resolve({ outcome: 'reset', accountId: 'acct-a' })
      await pendingRun
    })
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  it('rejects a mounted attempt once the surface scope map has moved to another host', () => {
    recordCodexResetSurfaceScope('status-bar', 'env-1:acct-a')
    expect(
      isCodexResetAttemptScopeCurrent({
        mounted: true,
        surface: 'status-bar',
        hostEnvironmentId: 'env-1',
        attemptAccountScopeKey: 'env-1:acct-a',
        latestMountedScopeKey: 'env-1:acct-a',
        startVisibleHostId: 'runtime:env-1'
      })
    ).toBe(true)

    recordCodexResetSurfaceScope('status-bar', 'env-2:acct-b')
    expect(
      isCodexResetAttemptScopeCurrent({
        mounted: true,
        surface: 'status-bar',
        hostEnvironmentId: 'env-1',
        attemptAccountScopeKey: 'env-1:acct-a',
        latestMountedScopeKey: 'env-1:acct-a',
        startVisibleHostId: 'runtime:env-1'
      })
    ).toBe(false)
  })
})
