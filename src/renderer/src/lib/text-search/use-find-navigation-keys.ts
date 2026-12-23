import { useEffect, type RefObject } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  matchFindNavigationShortcut,
  type FindNavigationDirection
} from './find-navigation-shortcut'

/**
 * While a surface's open find bar has matches, Mod+G / Mod+Shift+G inside that surface step through them.
 * Runs first and stops only those chords, so global owners (e.g. Source Control on Mod+Shift+G) keep
 * every other key, every event from outside the surface, and the chords themselves when nothing matches.
 */
export function useFindNavigationKeys(
  rootRef: RefObject<HTMLElement | null>,
  /** 0 while the find bar is closed or has no results. */
  matchCount: number,
  moveToMatch: (direction: FindNavigationDirection) => void
): void {
  // Why: like terminal find, which only steps once it has a query, an empty search must not swallow the chord.
  const active = matchCount > 0
  useEffect(() => {
    if (!active) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      const root = rootRef.current
      const target = event.target
      if (!root || !(target instanceof Node) || !root.contains(target)) {
        return
      }
      if (isImeOwnedKeyboardEvent(event)) {
        return
      }
      const direction = matchFindNavigationShortcut(event, getShortcutPlatform())
      if (direction === null) {
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      moveToMatch(direction)
    }
    addAppKeyListener('keydown', handleKeyDown, { first: true })
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [active, moveToMatch, rootRef])
}
