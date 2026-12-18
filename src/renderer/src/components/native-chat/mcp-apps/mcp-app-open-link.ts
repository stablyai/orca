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
  return async (url: string): Promise<void> => {
    const gesture = link().openingGesture()
    const canOpen = () =>
      current() && document.activeElement === frame && navigator.userActivation?.isActive === true
    if (gesture === undefined || !canOpen() || openingGesture === gesture) {
      throw new Error('Links open only from a click in the app.')
    }
    openingGesture = gesture
    const labeled = await resolveLocalhostHttpLinkDisplayUrl(url, { kind: 'local' })
    if (
      !(await link().confirmGesture(gesture)) ||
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
