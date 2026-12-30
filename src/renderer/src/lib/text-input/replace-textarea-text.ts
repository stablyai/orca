/** Makes `next` the text as one typed edit; it differs from the old text only in `start`..`end`.
 *  Setting `value` leaves Undo pointing at text that is gone: it does nothing, or puts deleted words back. */
export function replaceTextareaText(
  textarea: HTMLTextAreaElement,
  next: string,
  start: number,
  end: number
): boolean {
  const replacement = next.slice(start, next.length - (textarea.value.length - end))
  textarea.focus()
  textarea.setSelectionRange(start, end)
  return textarea.ownerDocument.execCommand('insertText', false, replacement)
}
