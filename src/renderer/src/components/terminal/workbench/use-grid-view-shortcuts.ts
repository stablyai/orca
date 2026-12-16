import { toggleWorkspaceLater } from '@/lib/workspace/grid-view/grid-view-core-store'
import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { focusActiveGridCell } from './focus-active-grid-cell'
import {
  matchGridViewShortcut,
  type GridViewShortcut
} from '../../../../../shared/keybindings/grid-view-shortcuts'
import type { KeybindingMatchOptions } from '../../../../../shared/keybindings/types'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import {
  canUseGridView,
  closeGridView,
  gridViewScreen,
  gridViewStore,
  useGridViewScreen
} from '@/lib/workspace/grid-view/grid-view-store'
import {
  activateGridCellByNumber,
  activateGridNeighbour,
  toggleGridViewFocus
} from '@/lib/workspace/grid-view/grid-view-activation'

/**
 * ⌥⌘1–9 make a cell active, ⌥⌘0 toggles focus mode, ⌥⌘arrows move between cells (only while the
 * grid shows, where they win over worktree history and bot items), ⌥⌘W closes the view, and ⌥⌘L
 * tags the active workspace "come back later", grid or not.
 */
export function useGridViewShortcuts(): void {
  const screen = useGridViewScreen()
  useEffect(() => {
    window.api?.gridViewState?.setScreen(screen)
  }, [screen])
  useEffect(() => () => window.api?.gridViewState?.setScreen('none'), [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      // A chord main replays (a double tap, a page's key) has no target: what has focus owns it.
      const target = event.target instanceof Element ? event.target : document.activeElement
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.key === 'Process' ||
        (target instanceof Element &&
          // The recorder takes chords; Monaco Find's own ⌥⌘ toggles (⌥⌘W whole word) and dialogs keep theirs.
          target.closest(
            '[data-shortcut-recorder-active], .monaco-editor .find-widget, [role="dialog"], [role="alertdialog"]'
          ) !== null) ||
        useAppStore.getState().activeModal !== 'none'
      ) {
        return
      }
      const { keybindings, settings, activeWorktreeId, activeView } = useAppStore.getState()
      const current = gridViewScreen(gridViewStore.getState(), activeWorktreeId, activeView)
      const platform = getShortcutPlatform()
      const options: KeybindingMatchOptions = {
        context:
          target instanceof HTMLElement && target.classList.contains('xterm-helper-textarea')
            ? 'terminal'
            : 'app',
        terminalShortcutPolicy: settings?.terminalShortcutPolicy
      }
      // Any workspace can be tagged "come back later", so its chord works in the workbench with no grid too.
      const shortcut: GridViewShortcut | null =
        matchGridViewShortcut(current, event, platform, keybindings, options) ??
        (current === 'none' &&
        activeView === 'terminal' &&
        activeWorktreeId &&
        canUseGridView() &&
        keybindingMatchesAction('gridView.toggleLater', event, platform, keybindings, options)
          ? { type: 'toggleLater' }
          : null)
      if (!shortcut) {
        return
      }
      // Claimed even at an edge or on a repeat, so the chord never falls through to worktree history.
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.repeat) {
        return
      }
      if (shortcut.type === 'activateCell') {
        activateGridCellByNumber(shortcut.cellNumber)
      } else if (shortcut.type === 'toggleFocus') {
        toggleGridViewFocus(current === 'grid')
      } else if (shortcut.type === 'move') {
        activateGridNeighbour(shortcut.direction)
      } else if (shortcut.type === 'toggleLater') {
        if (activeWorktreeId) {
          toggleWorkspaceLater(activeWorktreeId)
        }
        return
      } else {
        closeGridView()
        return
      }
      focusActiveGridCell()
    }
    addAppKeyListener('keydown', onKeyDown, { first: true })
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [])
}
