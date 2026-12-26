import { takesTyping } from '@/lib/text-input/focus/takes-typing'

let opener: HTMLElement | null = null

/** The store calls this before the page takes the keyboard, so leaving it can give it back. */
export function rememberStartPageOpener(alreadyShown: boolean): void {
  const focused = globalThis.document?.activeElement
  const typing =
    focused &&
    focused instanceof HTMLElement &&
    takesTyping(focused) &&
    focused.closest('[data-terminal-workbench-container]')
      ? focused
      : null
  // Pressed again from the page itself, New says nothing about where the user came from.
  if (typing || !alreadyShown) {
    opener = typing
  }
}

export function getStartPageOpener(): HTMLElement | null {
  return opener
}
