import { useEffect, useEffectEvent, type RefObject } from 'react'
import { keybindingMatchesAction } from '../../../../../../../shared/keybindings/matching'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '../../../../../store/index'
import { NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE } from '../../../subagents/native-chat-open-subagent'

/** `chat.openModelPicker`: toggles the picker of the chat that holds focus. */
export function useNativeChatModelPickerShortcut(
  focusReturn: { triggerRef: RefObject<HTMLElement | null>; notePick: () => void },
  open: boolean,
  canOpen: boolean,
  setOpen: (open: boolean) => void
): void {
  const onKeyDown = useEffectEvent((e: KeyboardEvent): void => {
    if (e.defaultPrevented || !(e.target instanceof Node)) {
      return
    }
    // An open picker owns the chord wherever focus is; its child lists are portaled out of it.
    if (!open) {
      const root = focusReturn.triggerRef.current?.closest('[data-native-chat-root]')
      // A subagent sheet is modal over this chat and leaves its composer inert.
      if (
        !canOpen ||
        !root?.contains(e.target) ||
        root.querySelector(`[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`)
      ) {
        return
      }
    }
    if (
      !keybindingMatchesAction(
        'chat.openModelPicker',
        e,
        getShortcutPlatform(),
        useAppStore.getState().keybindings
      )
    ) {
      return
    }
    e.preventDefault()
    e.stopPropagation()
    if (!e.repeat) {
      // Counts as a pick, so closing hands focus back to the composer rather than the pill.
      focusReturn.notePick()
      setOpen(!open)
    }
  })
  useEffect(() => {
    const listener = (e: KeyboardEvent): void => onKeyDown(e)
    addAppKeyListener('keydown', listener)
    return () => removeAppKeyListener('keydown', listener)
  }, [])
}
