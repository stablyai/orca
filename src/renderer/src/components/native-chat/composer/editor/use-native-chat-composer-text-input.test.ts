// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useImeEnterGestureOwnership } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useNativeChatComposerTextInput } from './use-native-chat-composer-text-input'

describe('useNativeChatComposerTextInput', () => {
  it('keeps only the composed text when a send clears the draft before the composition ends', () => {
    const input = document.createElement('textarea')
    input.value = 'sent '
    const textareaRef = { current: input }
    let saved = 'sent '
    const { result, rerender } = renderHook(
      ({ draft }) =>
        useNativeChatComposerTextInput({
          draft,
          draftScopeKey: 'chat',
          textareaRef,
          imeEnterGesture: useImeEnterGestureOwnership(),
          onDraftChange: (text) => (saved = text),
          onImeSettled: (element) => (saved = element.value),
          replaysHangulChord: true
        }),
      { initialProps: { draft: 'sent ' } }
    )
    result.current.compositionStart()
    input.value = 'sent に'
    rerender({ draft: '' })
    expect(input.value).toBe('sent に')

    input.value = 'sent 日本'
    const nativeEvent = new CompositionEvent('compositionend', { data: '日本' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only nativeEvent.
    result.current.compositionEnd({ nativeEvent } as React.CompositionEvent<HTMLDivElement>)
    rerender({ draft: saved })

    expect(saved).toBe('日本')
    expect(input.value).toBe('日本')
  })
})
