import { showBrowserOpenFailure } from '@/lib/browser/workspace/workspace-browser-open-failure-toast'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  openSystemHttpLinkReportingOutcome,
  resolveLocalhostHttpLinkDisplayUrl
} from '@/lib/browser/navigation/http-link-routing'

function openMcpAppWebLink(url: string): boolean {
  // Direct noopener opens return null even on success. Isolate a blank tab before navigation.
  let tab: Window | null = null
  try {
    const target = new URL(url)
    if (target.protocol !== 'https:' && target.protocol !== 'http:') {
      return false
    }
    tab = window.open('about:blank', '_blank')
    if (tab) {
      tab.opener = null
      const link = tab.document.createElement('a')
      link.href = target.href
      link.rel = 'noreferrer noopener'
      link.target = '_self'
      link.click()
      return true
    }
  } catch {
    tab?.close()
  }
  showBrowserOpenFailure(null)
  return false
}

export function createMcpAppLinkOpener(
  frame: HTMLIFrameElement,
  current: () => boolean,
  currentGesture: () => number | undefined
) {
  let openingGesture: number | undefined
  return async (url: string): Promise<void> => {
    const gesture = currentGesture()
    const canOpen = () =>
      gesture === currentGesture() &&
      current() &&
      document.activeElement === frame &&
      navigator.userActivation?.isActive === true
    if (!canOpen() || (gesture !== undefined && openingGesture === gesture)) {
      throw new Error('Links open only from a click in the app.')
    }
    openingGesture = gesture
    const labeled = await resolveLocalhostHttpLinkDisplayUrl(url, { kind: 'local' })
    const launch = isWebClientLocation() ? openMcpAppWebLink : openSystemHttpLinkReportingOutcome
    if (!canOpen() || !(await launch(labeled ?? url))) {
      if (openingGesture === gesture) {
        openingGesture = undefined
      }
      throw new Error('The link could not be opened.')
    }
  }
}
