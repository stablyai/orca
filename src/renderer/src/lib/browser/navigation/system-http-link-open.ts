import { showBrowserOpenFailure } from '../workspace/workspace-browser-open-failure-toast'

/** The one renderer route to the system browser for an address already resolved for it. */
export async function openSystemHttpLink(url: string): Promise<void> {
  await openSystemHttpLinkReportingOutcome(url)
}

/** Reports a failed launch and returns false for callers that need the outcome. */
export async function openSystemHttpLinkReportingOutcome(url: string): Promise<boolean> {
  try {
    await window.api.shell.openUrl(url)
    return true
  } catch {
    showBrowserOpenFailure(null)
    return false
  }
}
