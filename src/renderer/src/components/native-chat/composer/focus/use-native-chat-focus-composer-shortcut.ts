import { useEffect, type RefObject } from 'react'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import { normalizeTerminalShortcutPolicy } from '../../../../../../shared/keybindings/effective'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { globalShortcutTargetYields } from '@/lib/plugins/commands/plugin-command-keybindings'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { showTerminalShortcutCaptureNotification } from '@/lib/notifications/terminal-shortcut-capture-notification'
import { getKeybindingContext } from '../../../terminal/workbench/terminal-workspace-model'
import { useAppStore } from '../../../../store/index'
import type { NativeChatComposerHandle } from '../native-chat-composer-types'

const ACTION_ID = 'chat.focusComposer'

export type NativeChatFocusComposerShortcutArgs = {
  composerRef: RefObject<NativeChatComposerHandle | null>
  /** The pane is visible in the focused split group, so it is the chat the chord means. */
  revealed: boolean
  composerReady: boolean
  /** Another revealed chat (a floating panel) makes the destination ambiguous. */
  isOnlyRevealedChat: () => boolean
  sheetCoversComposer: () => boolean
}

/** `chat.focusComposer` moves focus from anywhere in the window into the revealed chat's composer (#56586). */
export function useNativeChatFocusComposerShortcut({
  composerRef,
  revealed,
  composerReady,
  isOnlyRevealedChat,
  sheetCoversComposer
}: NativeChatFocusComposerShortcutArgs): void {
  useEffect(() => {
    if (!revealed || !composerReady) {
      return
    }
    const platform = getShortcutPlatform()
    const onKeyDown = (e: KeyboardEvent): void => {
      // Why: plain typing bails before any binding lookup or DOM work on this window-wide listener.
      if (
        (!e.altKey && !e.ctrlKey && !e.metaKey) ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.key === 'Process'
      ) {
        return
      }
      const { keybindings, settings } = useAppStore.getState()
      const context = getKeybindingContext(e.target)
      const options = { context, terminalShortcutPolicy: settings?.terminalShortcutPolicy }
      if (
        !keybindingMatchesAction(ACTION_ID, e, platform, keybindings, options) ||
        !isOnlyRevealedChat() ||
        (e.target instanceof Element && e.target.closest('[data-shortcut-recorder-active]')) ||
        globalShortcutTargetYields(e, platform, keybindings, options, ACTION_ID) ||
        sheetCoversComposer() ||
        hasVisibleOverlay({ ignoreDismissed: true })
      ) {
        return
      }
      if (!composerRef.current?.focus({ caretAtEnd: true, glow: true })) {
        return
      }
      e.preventDefault()
      e.stopImmediatePropagation()
      if (
        context === 'terminal' &&
        normalizeTerminalShortcutPolicy(settings?.terminalShortcutPolicy) === 'orca-first'
      ) {
        showTerminalShortcutCaptureNotification({ actionId: ACTION_ID, platform, keybindings })
      }
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [composerReady, composerRef, isOnlyRevealedChat, revealed, sheetCoversComposer])
}
