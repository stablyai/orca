/** Makes a note's box as tall as its text. Returns whether its height changed. */
export function fitNoteField(field: HTMLTextAreaElement, minHeight = 0): boolean {
  const previousHeight = field.style.height
  field.style.height = 'auto'
  field.style.height = `${Math.min(Math.max(field.scrollHeight, minHeight), 240)}px`
  return field.style.height !== previousHeight
}

/** Fits the box again after its size changed. In a hidden zone the height of its text reads as zero. */
export function refitNoteField(field: HTMLTextAreaElement | null, minHeight = 0): void {
  if (field?.getClientRects().length) {
    fitNoteField(field, minHeight)
  }
}
