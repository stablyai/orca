import { useEffect, type RefObject } from 'react'
import { chatFontSizeActionForEvent, nativeChatOwnsFontZoom } from './native-chat-font-size'
import { writeNativeChatFontSize } from './native-chat-font-size-write'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '../../../store/index'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'

export function useNativeChatFontSize(
  enabled: boolean,
  rootRef?: RefObject<HTMLDivElement | null>
): void {
  useEffect(() => {
    if (!enabled || !isWebClientLocation()) {
      return
    }
    const platform = getShortcutPlatform()
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) {
        return
      }
      if (
        rootRef?.current &&
        (!(e.target instanceof Node) || !rootRef.current.contains(e.target))
      ) {
        return
      }
      // A Play run's terminal keeps its own zoom keys.
      if (e.target instanceof Element && e.target.closest('[data-native-chat-code-run-terminal]')) {
        return
      }
      const { settings, keybindings } = useAppStore.getState()
      if (!nativeChatOwnsFontZoom(settings?.nativeChatAppearance)) {
        return
      }
      const action = chatFontSizeActionForEvent(e, platform, keybindings)
      if (!action) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      void writeNativeChatFontSize(action)
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [enabled, rootRef])
}
