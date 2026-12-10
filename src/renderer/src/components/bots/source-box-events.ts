import type { ChangeEvent, KeyboardEvent } from 'react'

export const isPaste = (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>): boolean =>
  event.nativeEvent instanceof InputEvent &&
  /^insertFrom(Paste|Drop)/.test(event.nativeEvent.inputType)

/** Enter submits the form; Shift+Enter keeps a newline. IME candidate keys never reach here. */
export function submitOnEnter(event: KeyboardEvent<HTMLTextAreaElement>): void {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    event.currentTarget.form?.requestSubmit()
  }
}
