import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import {
  matchTabMoveToSplitAction,
  type TabMoveToSplitDirection
} from '../../../shared/keybindings/tab-move-to-split-definitions'
import type { KeybindingActionId } from '../../../shared/keybindings/types'

type TabMoveShortcutContext = {
  event: KeyboardEvent
  floatingWorkspaceFocused: boolean
  matchShortcut: (actionId: KeybindingActionId) => boolean
  notifyTerminalCapture: (actionId: KeybindingActionId) => void
  claimTabSwitch: () => boolean
}

// Repeats only follow their own first press, so the first press decides whether the held chord stays claimed.
let movedSplitChordCode: string | null = null

function forgetMovedSplitChord(): void {
  movedSplitChordCode = null
  window.removeEventListener('keydown', endHeldSplitChord, true)
  window.removeEventListener('keyup', endHeldSplitChord, true)
  window.removeEventListener('blur', forgetMovedSplitChord)
}

// A hold emits only repeats of its own key: releasing that key, or any other press (a re-added modifier), ends it.
function endHeldSplitChord(event: KeyboardEvent): void {
  const ownKey = event.code === movedSplitChordCode
  if (event.type === 'keyup' ? ownKey : !(event.repeat && ownKey)) {
    forgetMovedSplitChord()
  }
}

/** Move into a split on a first press; claim its held repeats only when that press moved a tab. */
export function dispatchTabMoveToSplitChord(
  event: KeyboardEvent,
  direction: TabMoveToSplitDirection,
  floatingPanelOwned: boolean
): boolean {
  if (event.repeat) {
    return event.code === movedSplitChordCode
  }
  const moved = dispatchWorkspaceTabCommand({
    type: 'move-to-split',
    direction,
    floatingPanelOwned
  })
  forgetMovedSplitChord()
  if (moved) {
    movedSplitChordCode = event.code
    window.addEventListener('keydown', endHeldSplitChord, true)
    window.addEventListener('keyup', endHeldSplitChord, true)
    window.addEventListener('blur', forgetMovedSplitChord)
  }
  return moved
}

/** Chords that move the focused group's active tab: reorder within the group, or into a new split. */
export function handleTerminalWorkspaceTabMoveShortcut({
  event,
  floatingWorkspaceFocused,
  matchShortcut,
  notifyTerminalCapture,
  claimTabSwitch
}: TabMoveShortcutContext): void {
  const moveTabDirection = matchShortcut('tab.moveRight')
    ? 1
    : matchShortcut('tab.moveLeft')
      ? -1
      : null
  if (moveTabDirection !== null) {
    if (claimTabSwitch()) {
      notifyTerminalCapture(moveTabDirection === 1 ? 'tab.moveRight' : 'tab.moveLeft')
      dispatchWorkspaceTabCommand({
        type: 'move',
        direction: moveTabDirection,
        floatingPanelOwned: floatingWorkspaceFocused
      })
    }
    return
  }
  const split = matchTabMoveToSplitAction(matchShortcut)
  // Claim the chord only when a tab moved, so an unmovable layout or hidden workbench lets it reach the focused surface.
  if (split && dispatchTabMoveToSplitChord(event, split.direction, floatingWorkspaceFocused)) {
    // Same claim as the tab-switch chords: Monaco ignores defaultPrevented and would also run the chord.
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    if (!event.repeat) {
      notifyTerminalCapture(split.id)
    }
  }
}
