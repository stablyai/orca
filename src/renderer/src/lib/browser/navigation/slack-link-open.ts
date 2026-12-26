import { openOwnedHttpLink } from './http-link-routing'

/** Opens a Slack link in the Slack app on this computer, or in the system browser without one. */
export async function openSlackLink(url: string): Promise<void> {
  if (!(await window.api.shell.openInSlackApp(url))) {
    openOwnedHttpLink(url, { sourceOwner: { kind: 'local' }, forceSystemBrowser: true })
  }
}
