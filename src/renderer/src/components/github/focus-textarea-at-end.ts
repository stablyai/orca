export function focusTextareaAtEnd(textarea: HTMLTextAreaElement | null): void {
  textarea?.setSelectionRange(textarea.value.length, textarea.value.length)
  textarea?.focus()
}
