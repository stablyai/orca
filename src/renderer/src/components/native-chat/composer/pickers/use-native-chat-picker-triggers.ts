import { useCallback, useMemo, type RefObject } from 'react'
import {
  insertNativeChatPickerTrigger,
  type NativeChatPickerTrigger
} from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type { NativeChatComposerInput } from '../editor/native-chat-composer-input'
import type { NativeChatComposerRoom } from '../native-chat-composer-types'
import type { NativeChatPickerState } from './use-native-chat-picker-state'

export type NativeChatPickerTriggers = {
  /** The `/` and `@` menus this composer has, each with a toolbar button. */
  triggers: readonly NativeChatPickerTrigger[]
  disabled: boolean
  open: (trigger: NativeChatPickerTrigger) => void
}

/** The composer's `/` and `@` buttons: each types its trigger at the caret, as a keystroke would. */
export function useNativeChatPickerTriggers({
  textareaRef,
  picker,
  room,
  disabled,
  isComposing
}: {
  textareaRef: RefObject<NativeChatComposerInput | null>
  picker: Pick<NativeChatPickerState, 'slashMenu' | 'menuAt'>
  room: NativeChatComposerRoom | undefined
  disabled: boolean
  isComposing: () => boolean
}): NativeChatPickerTriggers {
  const { slashMenu, menuAt } = picker
  // Outside a room of its own, `@` lists workspace files.
  const mentionMenu = !room || room.withFiles === true || room.mentions.length > 0
  const open = useCallback(
    (trigger: NativeChatPickerTrigger) => {
      const input = textareaRef.current
      if (!input || input.disabled) {
        return
      }
      input.focus()
      if (isComposing()) {
        return
      }
      const start = input.selectionStart ?? input.value.length
      const typed = insertNativeChatPickerTrigger(
        input.value,
        start,
        input.selectionEnd ?? start,
        trigger
      )
      // Where typing the trigger would open no menu, the button leaves the draft alone.
      if (menuAt(typed.draft, typed.caret) === (trigger === '/' ? 'slash' : 'mention')) {
        input.insertText?.(typed.text)
      }
    },
    [isComposing, menuAt, textareaRef]
  )
  return useMemo(
    () => ({
      triggers: [...(slashMenu ? (['/'] as const) : []), ...(mentionMenu ? (['@'] as const) : [])],
      disabled,
      open
    }),
    [disabled, mentionMenu, open, slashMenu]
  )
}
