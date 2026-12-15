// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useNativeChatComposerCaret } from './use-native-chat-composer-caret'

afterEach(cleanup)

describe('useNativeChatComposerCaret', () => {
  it('keeps the caret at draftLength when suggestion highlight or functional caret updates fire right after a scope switch', () => {
    const { result, rerender } = renderHook(
      ({ scopeKey, draftLength }) => useNativeChatComposerCaret(scopeKey, draftLength),
      { initialProps: { scopeKey: 'scope-a', draftLength: 0 } }
    )

    // Switch to another tab that already holds "/mysk" (length 5).
    rerender({ scopeKey: 'scope-b', draftLength: 5 })
    expect(result.current.caret).toBe(5)

    // useNativeChatPreferredSuggestion updates the active suggestion right after the scope switch;
    // the caret must remain at draftLength instead of snapping back to 0.
    act(() => {
      result.current.setActiveSuggestion(0)
    })
    expect(result.current.caret).toBe(5)

    // Switch to a third scope and apply a functional caret update before any numeric setCaret call.
    rerender({ scopeKey: 'scope-c', draftLength: 7 })
    act(() => {
      result.current.setCaret((prev) => prev - 1)
    })
    expect(result.current.caret).toBe(6)
  })
})
