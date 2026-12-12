import type { BrowserGuestLinkChordClick } from '../../../../shared/browser/guest-lifecycle/browser-guest-link-chord-click'

function parseBrowserGuestLinkChordClick(payload: unknown): BrowserGuestLinkChordClick | null {
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  if (
    !Object.hasOwn(payload, 'shiftKey') ||
    !Object.hasOwn(payload, 'metaKey') ||
    !Object.hasOwn(payload, 'ctrlKey') ||
    !Object.hasOwn(payload, 'altKey')
  ) {
    return null
  }
  return {
    shiftKey: 'shiftKey' in payload && payload.shiftKey === true,
    metaKey: 'metaKey' in payload && payload.metaKey === true,
    ctrlKey: 'ctrlKey' in payload && payload.ctrlKey === true,
    altKey: 'altKey' in payload && payload.altKey === true
  }
}

/** Shift+Cmd (Shift+Ctrl off macOS) on a click sends the link to the system browser, as elsewhere in Orca. */
export function isSystemBrowserLinkChord(
  payload: unknown,
  platform: NodeJS.Platform = process.platform
): boolean {
  const parsed = parseBrowserGuestLinkChordClick(payload)
  if (!parsed || !parsed.shiftKey || parsed.altKey) {
    return false
  }
  return platform === 'darwin'
    ? parsed.metaKey && !parsed.ctrlKey
    : parsed.ctrlKey && !parsed.metaKey
}
