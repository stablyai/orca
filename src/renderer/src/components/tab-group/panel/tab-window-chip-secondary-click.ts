type SecondaryClickEvent = Pick<MouseEvent, 'ctrlKey' | 'metaKey'>

/** macOS Ctrl-click is the native secondary click; the chip's menu handles it, not the window switch. */
export function isMacSecondaryClick(
  event: SecondaryClickEvent,
  isMac = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
): boolean {
  return isMac && event.ctrlKey && !event.metaKey
}
