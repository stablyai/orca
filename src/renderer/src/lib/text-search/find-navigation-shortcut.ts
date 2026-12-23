import { keyTokenFromInput } from '../../../../shared/keybindings/input-key-identities'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

export type FindNavigationDirection = 1 | -1

/** Set on an in-app find bar while it is open, so global chords such as Mod+Shift+G yield to it. */
export const FIND_BAR_OPEN_ATTRIBUTE = 'data-find-bar-open'

/** Mod+G steps to the next match and Mod+Shift+G to the previous one, like native macOS find. */
export function matchFindNavigationShortcut(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>,
  platform: NodeJS.Platform
): FindNavigationDirection | null {
  if (event.altKey) {
    return null
  }
  const mod =
    platform === 'darwin' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  if (!mod || keyTokenFromInput(event, platform) !== 'G') {
    return null
  }
  return event.shiftKey ? -1 : 1
}

/** True while any in-app find bar (terminal, Markdown preview, rich Markdown) is open. */
export function hasOpenFindBar(root: ParentNode = document): boolean {
  return root.querySelector(`[${FIND_BAR_OPEN_ATTRIBUTE}]`) !== null
}

/**
 * Handles the keys an open find bar owns once its surface has the event: Escape closes it, and
 * Mod+G / Mod+Shift+G step through matches. Returns true when the key was consumed.
 */
export function handleOpenFindBarKeyDown(
  event: KeyboardEvent,
  platform: NodeJS.Platform,
  {
    close,
    moveToMatch
  }: { close: () => void; moveToMatch: (direction: FindNavigationDirection) => void }
): boolean {
  const direction = matchFindNavigationShortcut(event, platform)
  const closes = event.key === 'Escape' && !isImeOwnedKeyboardEvent(event)
  if (direction === null && !closes) {
    return false
  }
  // Why: Mod+Shift+G is also Source Control's global chord, so the open find bar must claim it.
  event.preventDefault()
  event.stopPropagation()
  if (direction === null) {
    close()
  } else {
    moveToMatch(direction)
  }
  return true
}
