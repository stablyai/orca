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
 * Runs first and stops only those chords, so global owners (e.g. Source Control on Mod+Shift+G) keep
 * every other key and every event from outside the surface, whatever they are bound to.
 */
export function useFindNavigationKeys(
  rootRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  moveToMatch: (direction: FindNavigationDirection) => void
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
      event.preventDefault()
      event.stopImmediatePropagation()
      moveToMatch(direction)
    }
    addAppKeyListener('keydown', handleKeyDown, { first: true })
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [enabled, moveToMatch, rootRef])
}
