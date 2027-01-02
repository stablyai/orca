import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLimitTimes } from './use-mobile-native-chat-usage-limit'

vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) }
}))

const at = (hour: number, minute = 0) => Date.UTC(2027, 0, 4, hour, minute)

// Regression: after a move to another account, "is back" came while the first limit still ran, or never.
describe('useLimitTimes', () => {
  let renderer: ReactTestRenderer | null = null
  let times: ReturnType<typeof useLimitTimes>

  type Limit = { resetsAt?: number; continueAt: number; limitedAccount?: string }

  function Harness({ limit }: { limit: Limit }) {
    const { resetsAt, continueAt, limitedAccount } = limit
    times = useLimitTimes({ continueAt, limitedAccount, switchAt: undefined }, resetsAt)
    return null
  }
  const render = (limit: Limit) =>
    act(() => {
      renderer = create(createElement(Harness, { limit }))
    })
  const goTo = (time: number) => act(() => void vi.advanceTimersByTime(time - Date.now()))

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(at(12))
  })
  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    vi.useRealTimers()
  })

  it('is back at its own reset after a move to an account with room', () => {
    render({ resetsAt: at(15), continueAt: at(13) })
    goTo(at(14))
    expect(times).toMatchObject({ resetPassed: true, isBack: false })
    goTo(at(16))
    expect(times).toMatchObject({ resetPassed: true, isBack: true })
  })

  it('is not back when only the second account has reset, nor when only the first has', () => {
    render({ resetsAt: at(15), continueAt: at(14), limitedAccount: 'second@example.com' })
    goTo(at(14, 30))
    expect(times).toMatchObject({ resetPassed: true, isBack: false })
    goTo(at(15))
    expect(times.isBack).toBe(true)

    act(() => renderer?.unmount())
    render({ resetsAt: at(15), continueAt: at(17), limitedAccount: 'second@example.com' })
    goTo(at(16))
    expect(times).toMatchObject({ resetPassed: false, isBack: false })
  })

  it('is never back from a limit whose own reset is unknown', () => {
    render({ continueAt: at(14), limitedAccount: 'second@example.com' })
    goTo(at(16))
    expect(times).toMatchObject({ shownPassed: true, isBack: false })
  })
})
