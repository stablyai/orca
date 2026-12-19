import { showBrowserOpenFailure } from '@/lib/browser/workspace/workspace-browser-open-failure-toast'
import {
  openSystemHttpLinkReportingOutcome,
  resolveLocalhostHttpLinkDisplayUrl
} from '@/lib/browser/navigation/http-link-routing'

export function createMcpAppLinkOpener(
  frame: HTMLIFrameElement,
  current: () => boolean,
  link: () => {
    openingGesture: () => number | undefined
    confirmGesture: (id: number) => Promise<boolean>
  }
) {
  let openingGesture: number | undefined
  let failed: { gesture: number; url: string } | undefined
  return async (url: string, signal?: AbortSignal): Promise<void> => {
    const gesture = link().openingGesture()
    const canOpen = () =>
      current() && document.activeElement === frame && navigator.userActivation?.isActive === true
    if (
      gesture === undefined ||
      !canOpen() ||
      openingGesture === gesture ||
      (failed?.gesture === gesture && failed.url === url)
    ) {
      throw new Error('Links open only from a click in the app.')
    }
    openingGesture = gesture
    signal?.throwIfAborted()
    const labeled = await resolveLocalhostHttpLinkDisplayUrl(url, { kind: 'local' })
    signal?.throwIfAborted()
    const confirmed = await link().confirmGesture(gesture)
    signal?.throwIfAborted()
    if (!confirmed || !canOpen()) {
      if (current() && openingGesture === gesture) {
        showBrowserOpenFailure(null)
      }
      throw new Error('The link authorization expired.')
    }
    if (!(await openSystemHttpLinkReportingOutcome(labeled ?? url, { reportBlocked: true }))) {
      if (openingGesture === gesture) {
        failed = { gesture, url }
        openingGesture = undefined
      }
      throw new Error('The link could not be opened.')
    }
  }
}
