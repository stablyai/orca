import {
  openSystemHttpLinkReportingOutcome,
  resolveLocalhostHttpLinkDisplayUrl
} from '@/lib/browser/navigation/http-link-routing'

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
    if (
      !canOpen() ||
      !(await openSystemHttpLinkReportingOutcome(labeled ?? url, { reportBlocked: true }))
    ) {
      if (openingGesture === gesture) {
        openingGesture = undefined
      }
      throw new Error('The link could not be opened.')
    }
  }
}
