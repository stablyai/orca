import { useLayoutEffect, useRef, type RefObject } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { NativeChatComposerInput } from './native-chat-composer-input'

/** Cmd/Ctrl+B bolds a selection. With no selection the sidebar keeps that chord. */
export function useNativeChatComposerBoldChord(
  inputRef: RefObject<NativeChatComposerInput | null>,
  onSelect: (input: NativeChatComposerInput) => void
): {
  onSelect: (input: NativeChatComposerInput) => void
  onFocus: () => void
  onBlur: () => void
} {
  const owned = useRef(false)
  const own = (next: boolean): void => {
    if (owned.current === next) {
      return
    }
    owned.current = next
    window.api.ui.setMarkdownEditorFocused(next)
  }
  useLayoutEffect(
    () => () => {
      if (owned.current) {
        window.api.ui.setMarkdownEditorFocused(false)
      }
    },
    []
  )
  return {
    onSelect: useLatestHandler((input: NativeChatComposerInput) => {
      own(input.selectionStart !== input.selectionEnd)
      onSelect(input)
    }),
    onFocus: useLatestHandler(() => {
      const input = inputRef.current
      if (input) {
        own(input.selectionStart !== input.selectionEnd)
      }
    }),
    onBlur: useLatestHandler(() => {
      own(false)
    })
  }
}
