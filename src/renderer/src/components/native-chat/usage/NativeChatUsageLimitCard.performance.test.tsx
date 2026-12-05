// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { nextAccountInOrder } from '../../../../../shared/agent-accounts/next-account-in-order'
import { NativeChatUsageLimitCard } from './NativeChatUsageLimitCard'
import {
  UsageLimitActionsContext,
  type UsageLimitActions
} from './native-chat-usage-limit-actions-context'

const MINUTE = 60_000
const NOW = Date.parse('2026-06-02T12:00:00Z')
const KNOWN_RESET_DELAY = 10 * MINUTE
const EXPIRY_DELAY = 15 * MINUTE

const cases = [
  { accountCount: 100, resetKnown: true },
  { accountCount: 1_000, resetKnown: true },
  { accountCount: 100, resetKnown: false }
].map(({ accountCount, resetKnown }) => {
  const accounts = Array.from({ length: accountCount }, (_, index) => ({
    id: `account-${index}`,
    label: `Account ${index}`,
    signedIn: true,
    canOpen: true,
    spentUntil: resetKnown ? NOW + KNOWN_RESET_DELAY : null
  }))
  const recovery = nextAccountInOrder({ accounts, current: { spentUntil: null } })
  const actions: UsageLimitActions = {
    account: null,
    accountRecovery: { ...recovery, validUntil: NOW + EXPIRY_DELAY },
    disabled: false,
    preparing: false
  }
  return { accountCount, resetKnown, accounts, actions }
})

// PR #55172: account forecasts must not add an idle minute clock to cards whose own reset is unknown.
it.each(cases)(
  'keeps $accountCount visible cards idle (account reset known: $resetKnown)',
  ({ accountCount, resetKnown, accounts, actions }) => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const installInterval = globalThis.setInterval
    let minuteCallbacks = 0
    const intervals = vi.spyOn(globalThis, 'setInterval').mockImplementation((callback, delay) =>
      installInterval(() => {
        if (delay === MINUTE) {
          minuteCallbacks++
        }
        callback()
      }, delay)
    )
    const timeouts = vi.spyOn(globalThis, 'setTimeout')
    try {
      render(
        <TooltipProvider>
          <UsageLimitActionsContext.Provider value={actions}>
            {accounts.map(({ id }) => (
              <NativeChatUsageLimitCard
                key={id}
                block={{ type: 'text', text: 'Usage limit reached' }}
                failure={{ kind: 'usageLimitReached' }}
                agentName="Claude"
                onSummary={() => {}}
              />
            ))}
          </UsageLimitActionsContext.Provider>
        </TooltipProvider>
      )
      act(() => vi.advanceTimersByTime(2 * MINUTE))
      expect({
        minuteTimers: intervals.mock.calls.filter(([, delay]) => delay === MINUTE).length,
        minuteCallbacks,
        forecastExpiryTimers: timeouts.mock.calls.filter(([, delay]) => delay === EXPIRY_DELAY)
          .length
      }).toEqual({ minuteTimers: 0, minuteCallbacks: 0, forecastExpiryTimers: 0 })
      expect(timeouts.mock.calls.filter(([, delay]) => delay === KNOWN_RESET_DELAY)).toHaveLength(
        resetKnown ? accountCount : 0
      )
    } finally {
      cleanup()
      timeouts.mockRestore()
      intervals.mockRestore()
      visibility.mockRestore()
      vi.useRealTimers()
    }
  }
)
