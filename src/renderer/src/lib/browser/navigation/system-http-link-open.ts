import { showBrowserOpenFailure } from '../workspace/workspace-browser-open-failure-toast'

/** The one renderer route to the system browser for an address already resolved for it. */
export async function openSystemHttpLink(url: string, canContinue?: () => boolean): Promise<void> {
  await openSystemHttpLinkReportingOutcome(url, canContinue)
}

export async function openSystemHttpLinkReportingOutcome(
  url: string,
  canContinue?: () => boolean
): Promise<boolean> {
  if (canContinue?.() === false) {
    return false
  }
  try {
    await window.api.shell.openUrl(url)
    return true
  } catch {
    if (canContinue?.() !== false) {
      showBrowserOpenFailure(null)
    }
    return false
  }
}
