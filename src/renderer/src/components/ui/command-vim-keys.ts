import { layoutLetterFromKeyEvent } from '../../../../shared/keybindings/layout-letter'

const CMDK_VIM_LETTERS = new Set(['n', 'j', 'p', 'k'])

/** Latin letter a non-Latin-layout Ctrl+N/J/P/K stands for, since cmdk matches only `event.key`. */
export function nonLatinCmdkVimLetter(event: {
  key: string
  code?: string
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
}): string | null {
  if (!event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) {
    return null
  }
  const letter = layoutLetterFromKeyEvent(event)
  return CMDK_VIM_LETTERS.has(letter) && letter !== event.key.toLowerCase() ? letter : null
}
