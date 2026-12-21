import { app, shell } from 'electron'
import { slackAppLinkOf } from '../../../shared/connectors/slack-app-link'

/** Opens an http(s) URL outside Orca; a Slack web-client link opens in the Slack app when installed. */
export async function openSystemUrl(url: string): Promise<void> {
  const appLink = slackAppLinkOf(url)
  if (appLink && app.getApplicationNameForProtocol(appLink) !== '') {
    try {
      await shell.openExternal(appLink)
      return
    } catch {
      // The registered handler refused the link, so the browser opens it as before.
    }
  }
  await shell.openExternal(url)
}
