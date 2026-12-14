type SecondaryClickEvent = Pick<MouseEvent, 'ctrlKey' | 'metaKey'>

/** macOS Ctrl-click is the native secondary click; the toolbar menu handles it, not the primary action. */
export function isMacSecondaryClick(
  event: SecondaryClickEvent,
  isMac = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
): boolean {
  return isMac && event.ctrlKey && !event.metaKey
}
