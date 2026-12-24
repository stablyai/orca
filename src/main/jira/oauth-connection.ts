import { clearAttachmentImagesForSite } from './attachments/image-cache'
import { getDesktopJiraOAuth } from './oauth-desktop'
import { getSiteFile, inSiteRegistryOrder } from './site-credential-store'

export async function startJiraOAuth(senderId: number) {
  const oauth = getDesktopJiraOAuth()
  if (!oauth) {
    throw new Error('Jira OAuth is unavailable.')
  }
  return oauth.start((await getSiteFile()).sites, senderId)
}

export async function finishJiraOAuth(ticket: string, ids: string[], senderId: number) {
  const oauth = getDesktopJiraOAuth()
  if (!oauth) {
    throw new Error('Jira OAuth is unavailable.')
  }
  const { tokens, sites, replaceableSiteIds, signal } = await oauth.finish(ticket, ids, senderId)
  return inSiteRegistryOrder(async () => {
    const existing = [...(await getSiteFile()).sites, ...(await oauth.sites())]
    const replaced = existing.filter(
      (site) =>
        site.authType !== 'server' &&
        sites.some(
          (entry) =>
            entry.siteUrl === site.siteUrl &&
            (!site.oauthGrantId || entry.accountId === site.accountId)
        )
    )
    if (replaced.some((site) => !site.oauthGrantId && !replaceableSiteIds.includes(site.id))) {
      throw new Error(
        'A Jira API token connection was added. Start sign-in again to review the replacement.'
      )
    }
    signal.throwIfAborted()
    await oauth.add(tokens, sites)
    for (const site of replaced) {
      if (site.oauthGrantId) {
        await oauth.remove(site.oauthGrantId, site.id)
      }
      clearAttachmentImagesForSite(site.id)
    }
    await oauth.select(sites[0].id)
  })
}
