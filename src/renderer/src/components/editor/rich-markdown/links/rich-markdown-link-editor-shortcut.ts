import { keyTokenFromInput } from '../../../../../../shared/keybindings/input-key-identities'
import { textInputOwnsComposition } from '../../../../../../shared/keybindings/text-input-shortcut-policy'

export function isLinkEditorShortcut(
  event: Pick<KeyboardEvent, 'altKey' | 'code' | 'ctrlKey' | 'isComposing' | 'key' | 'metaKey'>,
  platform: NodeJS.Platform
): boolean {
  const isMac = platform === 'darwin'
  const modifier = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  // Why: on macOS keyTokenFromInput maps Option-composed keys (Cmd+Option+K -> ˚) back to K.
  return (
    modifier &&
    !(isMac && event.altKey) &&
    !textInputOwnsComposition(event) &&
    keyTokenFromInput(event, platform) === 'K'
  )
}
