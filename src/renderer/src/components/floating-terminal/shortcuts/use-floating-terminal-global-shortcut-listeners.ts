import { useEffect } from 'react'
import {
  isEventTargetInsideFloatingWorkspacePanel,
  isFloatingWorkspaceTerminalInputTarget,
  switchFloatingWorkspaceTab
} from '@/components/floating-terminal/workspace/floating-workspace-terminal-actions'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store/index'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import type { KeybindingActionId, KeybindingContext } from '../../../../../shared/keybindings/types'
import { toModifierDoubleTapEvent } from '../../../../../shared/keybindings/modifier-double-tap-detector'
import type { FloatingTerminalPanelLocalState } from '../state/use-floating-terminal-panel-local-state'
import type { FloatingTerminalPanelShortcuts } from './use-floating-terminal-panel-shortcuts'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { moveActiveTab } from '@/lib/workspace/tabs/workspace-tab-commands'
import { focusTabGroupInDirection } from '@/lib/workspace/tabs/tab-group-focus'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'

const FLOATING_TAB_SWITCH_ACTIONS: readonly KeybindingActionId[] = [
  'tab.nextSameType',
  'tab.previousSameType',
  'tab.nextAllTypes',
  'tab.previousAllTypes',
  'tab.nextTerminal',
  'tab.previousTerminal',
  'tab.moveLeft',
  'tab.moveRight'
]

type FloatingTerminalGlobalShortcutListenersInput = Pick<
  FloatingTerminalPanelLocalState,
  'panelRef' | 'doubleTapDetectorRef'
> &
  Pick<FloatingTerminalPanelShortcuts, 'floatingShortcutListenersRef'> & { open: boolean }

export function useFloatingTerminalGlobalShortcutListeners({
  panelRef,
  doubleTapDetectorRef,
  floatingShortcutListenersRef,
  open
}: FloatingTerminalGlobalShortcutListenersInput): void {
  useEffect(() => {
    if (!open || typeof document === 'undefined') {
      return
    }
    const doubleTapDetector = doubleTapDetectorRef.current
    const isPanelFocused = (): boolean => {
      const panel = panelRef.current
      const active = document.activeElement
      return Boolean(panel && active instanceof HTMLElement && panel.contains(active))
    }
    const handleFloatingPanelKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) {
        return
      }
      if (!isEventTargetInsideFloatingWorkspacePanel(event.target) && !isPanelFocused()) {
        doubleTapDetector?.reset()
        return
      }
      const detected = doubleTapDetector?.process(
        toModifierDoubleTapEvent({
          type: 'keyDown',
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
      const state = useAppStore.getState()
      const context: KeybindingContext = isFloatingWorkspaceTerminalInputTarget(event.target)
        ? 'terminal'
        : 'app'
      const matches = (actionId: KeybindingActionId): boolean =>
        keybindingMatchesAction(actionId, event, getShortcutPlatform(), state.keybindings, {
          context,
          terminalShortcutPolicy: state.settings?.terminalShortcutPolicy
        })
      const consume = (): void => {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
      }
      if (event.repeat) {
        // Why: a held tab chord switches once; its repeats must not reach the next terminal.
        if (FLOATING_TAB_SWITCH_ACTIONS.some(matches)) {
          consume()
        } else if (
          (matches('tab.focusLeftSplit') || matches('tab.focusRightSplit')) &&
          focusTabGroupInDirection(
            FLOATING_TERMINAL_WORKTREE_ID,
            matches('tab.focusLeftSplit') ? 'left' : 'right',
            { claimOnly: true }
          )
        ) {
          consume()
        }
        return
      }
      const dispatchShortcut =
        floatingShortcutListenersRef.current.handleFloatingPanelShortcutAction
      if (
        detected &&
        dispatchShortcut(
          { doubleTapModifier: detected.modifier, target: event.target },
          consume
        ) !== 'unmatched'
      ) {
        return
      }
      if (dispatchShortcut(event, consume) !== 'unmatched') {
        return
      }
      const switchSameTypeDirection = matches('tab.nextSameType')
        ? 1
        : matches('tab.previousSameType')
          ? -1
          : null
      const switchAllTypesDirection = matches('tab.nextAllTypes')
        ? 1
        : matches('tab.previousAllTypes')
          ? -1
          : null
      if (switchSameTypeDirection !== null || switchAllTypesDirection !== null) {
        consume()
        switchFloatingWorkspaceTab(
          useAppStore.getState(),
          switchAllTypesDirection ?? switchSameTypeDirection ?? 1,
          switchAllTypesDirection !== null ? 'all-types' : 'same-type'
        )
        return
      }
      const terminalTabDirection = matches('tab.nextTerminal')
        ? 1
        : matches('tab.previousTerminal')
          ? -1
          : null
      if (terminalTabDirection !== null) {
        consume()
        switchFloatingWorkspaceTab(useAppStore.getState(), terminalTabDirection, 'terminal')
        return
      }
      const moveTabDirection = matches('tab.moveRight') ? 1 : matches('tab.moveLeft') ? -1 : null
      if (moveTabDirection !== null) {
        consume()
        moveActiveTab(FLOATING_TERMINAL_WORKTREE_ID, moveTabDirection)
        return
      }
      const focusGroupDirection = matches('tab.focusLeftSplit')
        ? 'left'
        : matches('tab.focusRightSplit')
          ? 'right'
          : null
      if (
        focusGroupDirection !== null &&
        focusTabGroupInDirection(FLOATING_TERMINAL_WORKTREE_ID, focusGroupDirection)
      ) {
        consume()
      }
    }
    const handleFloatingPanelKeyUp = (event: KeyboardEvent): void => {
      if (!isPanelFocused()) {
        doubleTapDetector?.reset()
        return
      }
      doubleTapDetector?.process(
        toModifierDoubleTapEvent({
          type: 'keyUp',
          code: event.code,
          key: event.key,
          shift: event.shiftKey,
          control: event.ctrlKey,
          alt: event.altKey,
          meta: event.metaKey
        }),
        Date.now()
      )
    }
    const handleFloatingPanelBlur = (): void => doubleTapDetector?.reset()
    addAppKeyListener('keydown', handleFloatingPanelKeyDown)
    addAppKeyListener('keyup', handleFloatingPanelKeyUp)
    window.addEventListener('blur', handleFloatingPanelBlur)
    return () => {
      removeAppKeyListener('keydown', handleFloatingPanelKeyDown)
      removeAppKeyListener('keyup', handleFloatingPanelKeyUp)
      window.removeEventListener('blur', handleFloatingPanelBlur)
      doubleTapDetector?.reset()
    }
  }, [doubleTapDetectorRef, floatingShortcutListenersRef, open, panelRef])
}
