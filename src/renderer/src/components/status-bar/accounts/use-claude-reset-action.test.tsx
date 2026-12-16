// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ClaudeRateLimitResetOutcome,
  ProviderRateLimits,
  UseClaudeResetGrantRequest
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

const mocks = vi.hoisted(() => {
  const activeLocalAccountId: string | null = 'acct-a'
  return {
    skipConfirm: false,
    activeLocalAccountId,
    useGrant: vi.fn(
      async (_req: UseClaudeResetGrantRequest): Promise<ClaudeRateLimitResetOutcome> => 'reset'
    ),
    useHostGrant: vi.fn(
      async (
        _env: string,
        _req: UseClaudeResetGrantRequest
      ): Promise<{ outcome: ClaudeRateLimitResetOutcome }> => ({ outcome: 'reset' })
    ),
    updateSettings: vi.fn(async () => {})
  }
})

vi.mock('../../../store/index', () => {
  const getState = () => ({
    settings: {
      skipClaudeRateLimitResetConfirm: mocks.skipConfirm,
      activeClaudeManagedAccountId: mocks.activeLocalAccountId,
      activeClaudeManagedAccountIdsByRuntime: { host: mocks.activeLocalAccountId, wsl: {} }
    },
    updateSettings: mocks.updateSettings,
    redeemClaudeResetGrant: mocks.useGrant,
    rateLimits: { claudeTarget: { runtime: 'host', wslDistro: null } }
  })
  const useAppStore = (selector: (s: ReturnType<typeof getState>) => unknown) =>
    selector(getState())
  useAppStore.getState = getState
  useAppStore.subscribe = () => () => {}
  return { useAppStore }
})

vi.mock('@/runtime/provider-accounts/usage/runtime-claude-reset-grant-client', () => ({
  hostSupportsClaudeResetGrant: async () => true,
  redeemHostClaudeResetGrant: mocks.useHostGrant
}))

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))

const { useClaudeResetAction } = await import('./use-claude-reset-action')

const NOW = Date.parse('2026-12-06T12:00:00Z')
const FUTURE = Date.parse('2026-12-13T12:00:00Z')

function claudeWithGrants(multi = false): ProviderRateLimits {
  const grants = multi
    ? [
        {
          id: 'g_sess',
          kind: 'session' as const,
          resetsLeft: 2,
          endsAt: FUTURE,
          clears: ['five_hour' as const]
        },
        {
          id: 'g_full',
          kind: 'full' as const,
          resetsLeft: 1,
          endsAt: FUTURE,
          clears: ['five_hour' as const, 'seven_day' as const]
        }
      ]
    : [
        {
          id: 'g_sess',
          kind: 'session' as const,
          resetsLeft: 2,
          endsAt: FUTURE,
          clears: ['five_hour' as const]
        }
      ]
  return {
    provider: 'claude',
    session: { usedPercent: 100, windowMinutes: 300, resetsAt: FUTURE, resetDescription: null },
    weekly: { usedPercent: 40, windowMinutes: 10080, resetsAt: FUTURE, resetDescription: null },
    updatedAt: NOW,
    error: null,
    status: 'ok',
    rateLimitResetCredits: { availableCount: multi ? 3 : 2, nextExpiresAt: FUTURE },
    claudeResetGrants: { grants, exhausted: ['five_hour'] }
  }
}

describe('useClaudeResetAction', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    mocks.skipConfirm = false
    mocks.activeLocalAccountId = 'acct-a'
    mocks.useGrant.mockReset().mockResolvedValue('reset')
    mocks.useHostGrant.mockReset().mockResolvedValue({ outcome: 'reset' })
    mocks.updateSettings.mockReset().mockResolvedValue(undefined)
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('reuses the same in-memory requestId on Retry after retryable failure and clears it on final outcomes', async () => {
    mocks.useGrant.mockResolvedValueOnce('unconfirmed').mockResolvedValueOnce('notNext')
    const { result } = renderHook(() =>
      useClaudeResetAction(claudeWithGrants(false), null, null, true)
    )

    act(() => result.current.handleResetMenuSelect())
    expect(result.current.resetConfirmOpen).toBe(true)
    await act(() => result.current.handleConfirmReset())

    expect(result.current.resetFailed).toBe(true)
    const firstReq = mocks.useGrant.mock.calls[0]?.[0]
    expect(firstReq?.grantId).toBe('g_sess')

    // Retry skips dialog and reuses the exact same requestId.
    await act(async () => {
      result.current.handleResetMenuSelect()
    })
    expect(result.current.resetConfirmOpen).toBe(false)
    expect(mocks.useGrant).toHaveBeenCalledTimes(2)
    expect(mocks.useGrant.mock.calls[1]?.[0]).toEqual(firstReq)
    // Final outcome (notNext) clears Retry state.
    expect(result.current.resetFailed).toBe(false)
  })

  it("skips confirmation for Don't ask again only when one kind fits, and still asks when several kinds fit", async () => {
    mocks.skipConfirm = true
    const { result, rerender } = renderHook(
      ({ limits }) => useClaudeResetAction(limits, null, null, true),
      { initialProps: { limits: claudeWithGrants(false) } }
    )

    await act(async () => {
      result.current.handleResetMenuSelect()
    })
    expect(result.current.resetConfirmOpen).toBe(false)
    expect(mocks.useGrant).toHaveBeenCalledTimes(1)

    // With multiple kinds, dialog still opens and lets user pick full reset.
    mocks.useGrant.mockClear()
    rerender({ limits: claudeWithGrants(true) })
    act(() => result.current.handleResetMenuSelect())
    expect(result.current.resetConfirmOpen).toBe(true)
    expect(mocks.useGrant).not.toHaveBeenCalled()

    act(() => result.current.setSelectedKind('full'))
    await act(() => result.current.handleConfirmReset())
    expect(mocks.useGrant).toHaveBeenCalledTimes(1)
    expect(mocks.useGrant.mock.calls[0]?.[0]?.grantId).toBe('g_full')
  })

  it('closes confirmation and refuses to spend if the offer disappears while open', async () => {
    const empty: ProviderRateLimits = {
      ...claudeWithGrants(false),
      claudeResetGrants: null,
      rateLimitResetCredits: null
    }
    const { result, rerender } = renderHook(
      ({ limits }) => useClaudeResetAction(limits, null, null, true),
      { initialProps: { limits: claudeWithGrants(false) } }
    )
    act(() => result.current.handleResetMenuSelect())
    expect(result.current.resetConfirmOpen).toBe(true)

    rerender({ limits: empty })
    expect(result.current.resetConfirmOpen).toBe(false)
    await act(() => result.current.handleConfirmReset())
    expect(mocks.useGrant).not.toHaveBeenCalled()
  })

  it('aborts spend on cancel or eligibility loss during settings save, preserves retry across unrelated offer updates, and rejects expired offers at confirm', async () => {
    const save1 = Promise.withResolvers<void>()
    mocks.updateSettings.mockImplementationOnce(() => save1.promise)
    const { result, rerender } = renderHook(
      ({ limits, enabled }) => useClaudeResetAction(limits, null, null, true, enabled),
      { initialProps: { limits: claudeWithGrants(false), enabled: true } }
    )
    act(() => result.current.handleResetMenuSelect())
    act(() => result.current.setSkipFutureResetConfirm(true))
    let pendingConfirm: Promise<void>
    act(() => {
      pendingConfirm = result.current.handleConfirmReset()
    })
    act(() => result.current.setResetConfirmOpen(false))
    save1.resolve()
    await act(() => pendingConfirm!)
    expect(mocks.useGrant).not.toHaveBeenCalled()

    // Losing enabled during pending settings save also aborts spend.
    const save2 = Promise.withResolvers<void>()
    mocks.updateSettings.mockImplementationOnce(() => save2.promise)
    act(() => result.current.handleResetMenuSelect())
    act(() => result.current.setSkipFutureResetConfirm(true))
    act(() => {
      pendingConfirm = result.current.handleConfirmReset()
    })
    rerender({ limits: claudeWithGrants(false), enabled: false })
    save2.resolve()
    await act(() => pendingConfirm!)
    expect(mocks.useGrant).not.toHaveBeenCalled()

    // Sibling grant of the same kind changing resetsLeft preserves A's retry requestId, while A changing invalidates it.
    const sameKind1: ProviderRateLimits = {
      ...claudeWithGrants(false),
      claudeResetGrants: {
        exhausted: ['five_hour'],
        grants: [
          { id: 'g_a', kind: 'session', resetsLeft: 2, endsAt: FUTURE, clears: ['five_hour'] },
          { id: 'g_b', kind: 'session', resetsLeft: 1, endsAt: FUTURE, clears: ['five_hour'] }
        ]
      }
    }
    const sameKindBChanged: ProviderRateLimits = {
      ...sameKind1,
      claudeResetGrants: {
        exhausted: ['five_hour'],
        grants: [
          sameKind1.claudeResetGrants!.grants[0],
          { ...sameKind1.claudeResetGrants!.grants[1], resetsLeft: 2 }
        ]
      }
    }
    const sameKindAChanged: ProviderRateLimits = {
      ...sameKind1,
      claudeResetGrants: {
        exhausted: ['five_hour'],
        grants: [
          { ...sameKind1.claudeResetGrants!.grants[0], resetsLeft: 1 },
          { ...sameKind1.claudeResetGrants!.grants[1], resetsLeft: 2 }
        ]
      }
    }
    mocks.useGrant.mockResolvedValueOnce('unconfirmed').mockResolvedValueOnce('unconfirmed')
    rerender({ limits: sameKind1, enabled: true })
    act(() => result.current.handleResetMenuSelect())
    await act(() => result.current.handleConfirmReset())
    const req1 = mocks.useGrant.mock.calls[0]?.[0]?.requestId
    rerender({ limits: sameKindBChanged, enabled: true })
    expect(result.current.resetFailed).toBe(true)
    await act(async () => result.current.handleResetMenuSelect())
    expect(mocks.useGrant.mock.calls[1]?.[0]?.requestId).toBe(req1)
    rerender({ limits: sameKindAChanged, enabled: true })
    expect(result.current.resetFailed).toBe(false)

    // Expired grant at confirm time closes dialog without spending.
    mocks.useGrant.mockClear()
    rerender({ limits: claudeWithGrants(false), enabled: true })
    act(() => result.current.handleResetMenuSelect())
    vi.setSystemTime(FUTURE + 1000)
    await act(() => result.current.handleConfirmReset())
    expect(result.current.resetConfirmOpen).toBe(false)
    expect(mocks.useGrant).not.toHaveBeenCalled()
  })
})
