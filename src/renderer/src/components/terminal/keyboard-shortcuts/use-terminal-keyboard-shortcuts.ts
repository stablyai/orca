import { useEffect } from 'react'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent
} from '../../../../../shared/keybindings/modifier-double-tap-detector'
import { isDoubleTapBinding } from '../../../../../shared/keybindings/normalization'
import { textInputOwnsComposition } from '../../../../../shared/keybindings/text-input-shortcut-policy'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { showTerminalShortcutCaptureNotification } from '@/lib/notifications/terminal-shortcut-capture-notification'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { getKeybindingContext } from '../workbench/terminal-workspace-model'
import { handleTerminalWorkspaceKeyDown } from './terminal-workspace-keydown'
import type { TerminalActivationController } from '../tab-lifecycle/use-terminal-activation-actions'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { isFloatingWorkspaceKeyTarget } from '@/components/floating-terminal/workspace/floating-workspace-terminal-actions'

const OPEN_NEW_TAB_MENU_ACTION = 'tab.openNewTabMenu'

function isShortcutRecorderTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-shortcut-recorder-active]') !== null
}

function isWorkspaceViewShown(state: AppState): boolean {
  return state.activeView === 'terminal' && !selectWorktreeCreationSurfaceShown(state)
}

export function useTerminalKeyboardShortcuts(controller: TerminalActivationController): void {
  const {
    activeWorktreeId,
    handleCloseAllFiles,
    handleNewBrowserTab,
    handleNewBrowserTabSplitRight,
    handleNewFile,
    handleNewSimulatorTab,
    handleNewTab,
    keybindings,
    mobileEmulatorEnabled,
    terminalShortcutPolicy
  } = controller
  useEffect(() => {
    const isMac = navigator.userAgent.includes('Mac')
    const shortcutPlatform: NodeJS.Platform = isMac
      ? 'darwin'
      : navigator.userAgent.includes('Windows')
        ? 'win32'
        : 'linux'
    const menuBindings = keybindings[OPEN_NEW_TAB_MENU_ACTION]
    const doubleTapDetector = menuBindings?.some(isDoubleTapBinding)
      ? new ModifierDoubleTapDetector()
      : null
    const resetDoubleTap = (): void => doubleTapDetector?.reset()
    const detectDoubleTap = (event: KeyboardEvent) => {
      if (!doubleTapDetector) {
        return null
      }
      if (
        event.defaultPrevented ||
        isShortcutRecorderTarget(event.target) ||
        textInputOwnsComposition(event)
      ) {
        doubleTapDetector.reset()
        return null
      }
      return doubleTapDetector.process(
        toModifierDoubleTapEvent({
          type: event.type === 'keydown' ? 'keyDown' : 'keyUp',
          code: event.code,
          key: event.key,
          shift: event.shiftKey,
          control: event.ctrlKey,
          alt: event.altKey,
          meta: event.metaKey,
          isAutoRepeat: event.repeat
        }),
        Date.now()
      )
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      // The workbench stays mounted behind other pages; do not act on tabs the user cannot see.
      const floatingPanelOwned = isFloatingWorkspaceKeyTarget(event.target)
      if (!floatingPanelOwned && !isWorkspaceViewShown(useAppStore.getState())) {
        resetDoubleTap()
        return
      }
      const detected = detectDoubleTap(event)
      const input = detected ? { doubleTapModifier: detected.modifier } : event
      const context = menuBindings?.length ? getKeybindingContext(event.target) : null
      if (
        context !== null &&
        !event.defaultPrevented &&
        !event.repeat &&
        !isShortcutRecorderTarget(event.target) &&
        !textInputOwnsComposition(event) &&
        keybindingMatchesAction(OPEN_NEW_TAB_MENU_ACTION, input, shortcutPlatform, keybindings, {
          context,
          terminalShortcutPolicy
        }) &&
        !textFieldClaimsActionKey(event, OPEN_NEW_TAB_MENU_ACTION) &&
        dispatchWorkspaceTabCommand({ type: 'open-new-tab-menu', floatingPanelOwned })
      ) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (context === 'terminal' && terminalShortcutPolicy === 'orca-first') {
          showTerminalShortcutCaptureNotification({
            actionId: OPEN_NEW_TAB_MENU_ACTION,
            platform: shortcutPlatform,
            keybindings
          })
        }
        return
      }
      handleTerminalWorkspaceKeyDown(event, controller, shortcutPlatform)
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      detectDoubleTap(event)
    }
    addAppKeyListener('keydown', onKeyDown)
    if (doubleTapDetector) {
      addAppKeyListener('keyup', onKeyUp)
      window.addEventListener('blur', resetDoubleTap)
    }
    return () => {
      removeAppKeyListener('keydown', onKeyDown)
      if (doubleTapDetector) {
        removeAppKeyListener('keyup', onKeyUp)
        window.removeEventListener('blur', resetDoubleTap)
      }
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- preserve the original listener refresh contract across extraction.
  }, [
    activeWorktreeId,
    handleNewBrowserTab,
    handleNewBrowserTabSplitRight,
    handleNewSimulatorTab,
    handleNewFile,
    handleNewTab,
    handleCloseAllFiles,
    keybindings,
    mobileEmulatorEnabled,
    terminalShortcutPolicy
  ])
}
