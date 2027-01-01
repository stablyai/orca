// Chromium blurs the field on an app switch but keeps it active for when the user returns.
export function isWindowBlur(field: HTMLElement): boolean {
  const doc = field.ownerDocument
  return doc.activeElement === field && !doc.hasFocus()
}
