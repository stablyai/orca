import {
  nativeChatPromptClaimsShortcut,
  type TextShortcutInput
} from '../../../../shared/keybindings/text-input-shortcut-policy'

const RICH_TEXT_LETTERS: ReadonlySet<string> = new Set(['KeyB', 'KeyI', 'KeyU', 'KeyK'])

/** Whether a key pressed in a text field may run a Quibo shortcut: a Cmd or Ctrl chord that no field edits or types with. */
export function mayRunFromTextField(
  input: TextShortcutInput,
  platform: NodeJS.Platform,
  richText: boolean
): boolean {
  const isMac = platform === 'darwin'
  if (!(input.ctrlKey || (isMac && input.metaKey))) {
    return false
  }
  // Orca's rule for its chat prompt: clipboard, undo, movement, AltGr text and composition stay there.
  if (nativeChatPromptClaimsShortcut(input, platform)) {
    return false
  }
  // Paste and match style on macOS.
  if (isMac && input.metaKey && input.altKey && input.code === 'KeyV') {
    return false
  }
  const plainPrimary = !input.altKey && !input.shiftKey && input.metaKey !== input.ctrlKey
  return !(richText && plainPrimary && RICH_TEXT_LETTERS.has(input.code ?? ''))
}
