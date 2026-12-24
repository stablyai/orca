// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useNativeChatHistoryRetention } from './use-native-chat-history-retention'

afterEach(() => {
  cleanup()
})

describe('useNativeChatHistoryRetention', () => {
  it('does not release a newer question lease when an older cleanup arrives', () => {
    const first = vi.fn()
    const second = vi.fn()
    const retainHistory = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second)
    const root = { current: document.createElement('div') }
    const { result } = renderHook(() =>
      useNativeChatHistoryRetention({ retainHistory, root, sourceKey: 'stale' })
    )
    let stale = (_landed: boolean): void => {}
    let current = (_landed: boolean): void => {}
    act(() => {
      stale = result.current.beginQuestion()
      current = result.current.beginQuestion()
      stale(false)
    })
    expect(first).toHaveBeenCalledExactlyOnceWith(true)
    expect(second).not.toHaveBeenCalled()
    act(() => current(false))
    expect(second).toHaveBeenCalledExactlyOnceWith(true)
  })
  it.each([false, true])(
    'promotes a landed question without replacing a browsing hold (already held: %s)',
    (held) => {
      const browsingRelease = vi.fn()
      const questionRelease = vi.fn()
      const retainHistory = vi
        .fn()
        .mockReturnValueOnce(held ? browsingRelease : questionRelease)
        .mockReturnValue(questionRelease)
      const root = { current: document.createElement('div') }
      const { result } = renderHook(() =>
        useNativeChatHistoryRetention({ retainHistory, root, sourceKey: 'question-success' })
      )
      if (held) {
        act(() => result.current.leaveEnd())
      }
      act(() => {
        const finish = result.current.beginQuestion()
        result.current.leaveEnd()
        finish(true)
        result.current.leaveEnd()
      })
      expect(retainHistory).toHaveBeenCalledTimes(held ? 2 : 1)
      if (held) {
        expect(questionRelease).toHaveBeenCalledExactlyOnceWith(true)
        expect(browsingRelease).not.toHaveBeenCalled()
      } else {
        expect(questionRelease).not.toHaveBeenCalled()
      }
    }
  )
  it.each([false, true])(
    'separates a failed question hold from prior browsing (already held: %s)',
    (held) => {
      const browsingRelease = vi.fn()
      const questionRelease = vi.fn()
      const retainHistory = vi
        .fn()
        .mockReturnValueOnce(held ? browsingRelease : questionRelease)
        .mockReturnValue(questionRelease)
      const trimHistory = vi.fn()
      const root = { current: document.createElement('div') }
      const { result } = renderHook(() =>
        useNativeChatHistoryRetention({ retainHistory, trimHistory, root, sourceKey: 'question' })
      )
      if (held) {
        act(() => result.current.leaveEnd())
      }
      let finish = (_landed: boolean): void => {}
      act(() => {
        finish = result.current.beginQuestion()
        result.current.leaveEnd()
        finish(false)
      })
      expect(questionRelease).toHaveBeenCalledExactlyOnceWith(true)
      expect(browsingRelease).not.toHaveBeenCalled()
      expect(trimHistory).not.toHaveBeenCalled()
      act(() => result.current.leaveEnd())
      expect(retainHistory).toHaveBeenCalledTimes(2)
      act(() => finish(true))
      expect(browsingRelease).not.toHaveBeenCalled()
    }
  )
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
