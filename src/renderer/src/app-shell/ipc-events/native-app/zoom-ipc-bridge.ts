import { nativeChatOwnsFontZoom } from '@/components/native-chat/appearance/native-chat-font-size'
import { writeNativeChatFontSize } from '@/components/native-chat/appearance/native-chat-font-size-write'
import { applyUIZoom } from '@/app-shell/chrome/ui-zoom'
import { shortcutPlatform } from '@/app-shell/chrome/app-window-chrome'
import { dispatchTerminalZoom, subscribeTerminalZoom } from '@/app-shell/chrome/zoom-dispatch'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getKeybindingContext } from '@/lib/app-commands/app-command-input'
import { showTerminalShortcutCaptureNotification } from '@/lib/notifications/terminal-shortcut-capture-notification'
import { pluginCommandMatchesChord } from '#shared/plugins/contributions/plugin-command-chord-match'
import { isWorkspaceScopedPluginContext } from '#shared/plugins/contributions/plugin-command-contribution'
import {
  collectActivePluginCommands,
  usePluginPanelsStore
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { hasDirectZoomInBinding } from '#shared/keybindings/matching'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  computeEditorFontSize,
  nextEditorFontZoomLevel
} from '../../../../../shared/editor/editor-font-zoom'
import { resolveEditorBaseFontSize } from '../../../../../shared/editor/editor-typography'
import {
  zoomLevelToPercent,
  stepUIZoomLevel
} from '../../../../../shared/app-lifecycle/windows/ui-zoom-level'
import { normalizeTerminalShortcutPolicy } from '../../../../../shared/keybindings/effective'
import {
  getWindowShortcutActionId,
  windowShortcutActionCapturesTerminal
} from '../../../../../shared/keybindings/window-shortcut-policy'
import { resolveZoomShortcutDirection } from '../../../../../shared/keybindings/zoom-shortcut-direction'
import { dispatchZoomLevelChanged } from '@/app-shell/chrome/zoom-events'

import { useAppStore } from '@/store/index'
import { focusedBrowserPageId, resolveZoomTarget } from '@/app-shell/chrome/resolve-zoom-target'
import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import { dispatchBrowserPageZoom } from '@/components/browser-pane/host-guest/viewport/browser-page-zoom'
import {
  requestFrontDialogViewerZoom,
  requestViewerZoom
} from '@/components/editor/viewer-viewport/viewer-zoom-request'

export function registerZoomIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    subscribeTerminalZoom((direction) => {
      const store = useAppStore.getState()
      const { activeView, activeTabType, editorFontZoomLevel, setEditorFontZoomLevel, settings } =
        store
      const target = resolveZoomTarget({
        activeView,
        activeTabType,
        activeElement: document.activeElement,
        startPageShown: selectStartPageShown(store)
      })
      if (target === 'chat' && nativeChatOwnsFontZoom(settings?.nativeChatAppearance)) {
        void writeNativeChatFontSize(
          direction === 'in' ? 'increase' : direction === 'out' ? 'decrease' : 'reset'
        )
        return
      }
      if (target === 'terminal') {
        return
      }
      if (target === 'browser') {
        const browserPageId = focusedBrowserPageId(document.activeElement)
        if (browserPageId) {
          dispatchBrowserPageZoom({ browserPageId, direction })
        }
        return
      }
      if (target === 'editor') {
        // Why: a PDF or image owns its zoom; editor font zoom would change nothing visible.
        if (requestViewerZoom(direction)) {
          return
        }
        const next = nextEditorFontZoomLevel(editorFontZoomLevel, direction)
        setEditorFontZoomLevel(next)
        void window.api.ui.set({ editorFontZoomLevel: next })

        // Why: mirror the editor's base font + clamping so the overlay percent matches the rendered size.
        const baseFontSize = resolveEditorBaseFontSize(settings)
        const actual = computeEditorFontSize(baseFontSize, next)
        const percent = Math.round((actual / baseFontSize) * 100)
        dispatchZoomLevelChanged('editor', percent)
        return
      }
      // Why: viewer dialogs are portaled outside every pane, so only the editor branch above reached them.
      if (requestFrontDialogViewerZoom(direction)) {
        return
      }

      const current = window.api.ui.getZoomLevel()
      const next = stepUIZoomLevel(current, direction)

      applyUIZoom(next)
      void window.api.ui.set({ uiZoomLevel: next })

      dispatchZoomLevelChanged('ui', zoomLevelToPercent(next))
    })
  )

  // Secondary full windows resolve zoom chords locally so normal typing runs with zero before-input-event listeners.
  if (!isMainWindow()) {
    let sandboxedFrameFocused = false
    const syncSandboxedFrameFocus = (focused: boolean): void => {
      if (sandboxedFrameFocused === focused) {
        return
      }
      sandboxedFrameFocused = focused
      window.api?.ui?.setSandboxedFrameFocused?.(focused)
    }
    const isSandboxedFrame = (el: Element | null): boolean =>
      el instanceof HTMLIFrameElement && el.hasAttribute('sandbox')
    const onWindowBlur = (): void => {
      if (isSandboxedFrame(document.activeElement)) {
        syncSandboxedFrameFocus(true)
      }
    }
    const onWindowFocus = (): void => {
      syncSandboxedFrameFocus(false)
    }
    const onDocumentFocusIn = (event: FocusEvent): void => {
      if (!(event.target instanceof Element) || !isSandboxedFrame(event.target)) {
        syncSandboxedFrameFocus(false)
      }
    }
    const onSecondaryZoomKeyDown = (event: KeyboardEvent): void => {
      if (sandboxedFrameFocused) {
        syncSandboxedFrameFocus(false)
      }
      // Zoom actions always require a modifier; skip DOM/store work on plain typing keystrokes.
      if (!event.metaKey && !event.ctrlKey && !event.altKey) {
        return
      }
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.key === 'Process' ||
        event.getModifierState('AltGraph')
      ) {
        return
      }
      if (
        event.target instanceof Element &&
        event.target.closest('[data-shortcut-recorder-active]') !== null
      ) {
        return
      }
      const { activeWorktreeId, keybindings, settings } = useAppStore.getState()
      const context = getKeybindingContext(event.target)
      const terminalShortcutPolicy = normalizeTerminalShortcutPolicy(
        settings?.terminalShortcutPolicy
      )
      const options = { context, terminalShortcutPolicy }
      const direction = resolveZoomShortcutDirection(event, shortcutPlatform, keybindings, options)
      if (!direction) {
        return
      }
      if (direction === 'in' && !hasDirectZoomInBinding(event, shortcutPlatform, keybindings)) {
        // Leave the original chord with the plugin router, as in the main window.
        const commands = collectActivePluginCommands(usePluginPanelsStore.getState().plugins)
        if (
          commands.some(
            (command) =>
              (Boolean(activeWorktreeId) || !isWorkspaceScopedPluginContext(command.context)) &&
              pluginCommandMatchesChord(command, event, shortcutPlatform, keybindings, options)
          )
        ) {
          return
        }
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      const action = { type: 'zoom', direction } as const
      if (
        context === 'terminal' &&
        terminalShortcutPolicy === 'orca-first' &&
        windowShortcutActionCapturesTerminal(action)
      ) {
        const actionId = getWindowShortcutActionId(action)
        if (actionId) {
          showTerminalShortcutCaptureNotification({
            actionId,
            platform: shortcutPlatform,
            keybindings
          })
        }
      }
      dispatchTerminalZoom(direction)
    }
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
    document.addEventListener('focusin', onDocumentFocusIn, true)
    addAppKeyListener('keydown', onSecondaryZoomKeyDown, { first: true })
    unsubs.push(() => {
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('focus', onWindowFocus)
      document.removeEventListener('focusin', onDocumentFocusIn, true)
      removeAppKeyListener('keydown', onSecondaryZoomKeyDown)
      syncSandboxedFrameFocus(false)
    })
  }
}
