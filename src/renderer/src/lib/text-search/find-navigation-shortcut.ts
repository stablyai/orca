import { keyTokenFromInput } from '../../../../shared/keybindings/input-key-identities'

export type FindNavigationDirection = 1 | -1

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
