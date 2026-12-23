import { useEffect, type RefObject } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  matchFindNavigationShortcut,
  type FindNavigationDirection
} from './find-navigation-shortcut'

/**
 * While a surface's find bar is open, Mod+G / Mod+Shift+G inside that surface step through its matches.
 * Runs first and claims the chord only when `moveToMatch` actually moved, so global owners (e.g. Source
 * Control on Mod+Shift+G) keep every other key, every event from outside the surface, and the chords
 * themselves whenever the live query has nothing to step to.
 */
export function useFindNavigationKeys(
  rootRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  /** Steps from the live query and returns whether there was a match to move to. */
  moveToMatch: (direction: FindNavigationDirection) => boolean
): void {
  useEffect(() => {
    if (!enabled) {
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
      // Why: gate on the live result, not a debounced count, so an empty or just-edited query never
      // swallows the chord (Source Control still opens) and a freshly typed match steps at once.
      if (moveToMatch(direction)) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
    addAppKeyListener('keydown', handleKeyDown, { first: true })
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [enabled, moveToMatch, rootRef])
}
