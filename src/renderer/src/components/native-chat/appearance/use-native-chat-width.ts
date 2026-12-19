import { useEffect, type RefObject } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import {
  shortcutProducesText,
  textInputOwnsComposition
} from '../../../../../shared/keybindings/text-input-shortcut-policy'
import { useAppStore } from '../../../store/index'
import { chatWidthDirectionForEvent, writeNativeChatWidth } from './native-chat-width'

export function useNativeChatWidth(
  enabled: boolean,
  rootRef?: RefObject<HTMLDivElement | null>
): void {
  useEffect(() => {
    if (!enabled) {
      return
    }
    const platform = getShortcutPlatform()
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || textInputOwnsComposition(e)) {
        return
      }
      if (
        e.target instanceof Element &&
        e.target.closest('[data-shortcut-recorder-active]') !== null
      ) {
        return
      }
      const root = rootRef?.current
      if (
        root &&
        (!(e.target instanceof Node) ||
          (!root.contains(e.target) &&
            !(e.target.contains(root) && !hasVisibleOverlay({ ignoreDismissed: true }))))
      ) {
        return
      }
      const direction = chatWidthDirectionForEvent(e, platform, useAppStore.getState().keybindings)
      if (!direction) {
        return
      }
      if (shortcutProducesText(e, platform) && isEditableTarget(e.target)) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      const measuredElement =
        root?.querySelector<HTMLElement>('[data-native-chat-transcript-column]') ??
        root?.querySelector<HTMLElement>('[data-native-chat-scroll]') ??
        root
      const measuredWidth = measuredElement?.clientWidth ?? null
      void writeNativeChatWidth(direction, measuredWidth)
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [enabled, rootRef])
}
