// @vitest-environment happy-dom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NativeChatLoadingCue } from '../../host-access/NativeChatLoadingCue'
import type { NativeChatCatchUp } from './native-chat-catch-up'
import { NativeChatOlderHistoryRow } from './NativeChatOlderHistoryRow'
import { useNativeChatLatestWait } from './use-native-chat-latest-wait'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const pass = (ms: number): void => {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

describe('chat loading signs', () => {
  it('drops the latest-messages line with the wait, and delays it again for the next one', () => {
    const { result, rerender } = renderHook(
      ({ catchUp, rowCount }: { catchUp: NativeChatCatchUp; rowCount: number }) =>
        useNativeChatLatestWait({
          isVisible: true,
          catchUp,
          rowCount,
          awayFromEnd: false,
          transcriptKey: 'chat'
        }),
      { initialProps: { catchUp: 'waiting', rowCount: 0 } }
    )
    pass(1000)
    expect(result.current).toBe(false)

    rerender({ catchUp: 'waiting', rowCount: 3 })
    pass(399)
    expect(result.current).toBe(false)
    pass(1)
    expect(result.current).toBe(true)

    rerender({ catchUp: null, rowCount: 3 })
    expect(result.current).toBe(false)

    rerender({ catchUp: 'waiting', rowCount: 3 })
    expect(result.current).toBe(false)
    pass(400)
    expect(result.current).toBe(true)
  })

  it('does not bring back a finished earlier-messages label after a short latest-messages line', () => {
    const row = (loadingEarlier: boolean, quiet: boolean): React.JSX.Element =>
      createElement(NativeChatOlderHistoryRow, {
        olderHistory: {
          sentinelRef: () => undefined,
          isAutoLoadEnabled: true,
          loadFailed: false,
          loadEarlierManually: () => undefined
        },
        loadingEarlier,
        quiet
      })
    const { container, rerender } = render(row(true, false))
    pass(200)
    expect(container.textContent).toBe('Loading earlier messages…')
    rerender(row(true, true))
    pass(100)
    rerender(row(false, false))
    expect(container.textContent).toBe('')
  })

  it('says an empty chat is loading in words, with no spinner', () => {
    const { container } = render(createElement(NativeChatLoadingCue))
    expect(container.textContent).toBe('Loading chat…')
    expect(container.querySelector('svg')).toBeNull()
  })
})
