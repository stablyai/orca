// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useNativeChatHistoryRetention } from './use-native-chat-history-retention'

afterEach(() => {
  cleanup()
})

describe('useNativeChatHistoryRetention', () => {
  it('parks the history hold without trimming when unmounting while browsing', () => {
    const release = vi.fn()
    const retainHistory = vi.fn(() => release)
    const trimHistory = vi.fn()
    const root = { current: document.createElement('div') }

    const { result, unmount } = renderHook(() =>
      useNativeChatHistoryRetention({
        retainHistory,
        trimHistory,
        root,
        sourceKey: 'session-1'
      })
    )

    act(() => {
      result.current.leaveEnd()
    })
    expect(retainHistory).toHaveBeenCalledTimes(1)

    unmount()
    expect(release).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenCalledWith(true)
    expect(trimHistory).not.toHaveBeenCalled()
  })

  it('releases without parking and trims when returning to the end', () => {
    const release = vi.fn()
    const retainHistory = vi.fn(() => release)
    const trimHistory = vi.fn()
    const root = { current: document.createElement('div') }

    const { result } = renderHook(() =>
      useNativeChatHistoryRetention({
        retainHistory,
        trimHistory,
        root,
        sourceKey: 'session-2'
      })
    )

    act(() => {
      result.current.leaveEnd()
      result.current.returnToEnd()
    })

    expect(release).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenCalledWith()
    expect(trimHistory).toHaveBeenCalledTimes(1)
  })
})
