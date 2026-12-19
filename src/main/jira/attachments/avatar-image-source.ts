import type { JiraSite } from '../../../shared/jira/jira-types'
import { isJiraGatewayBaseUrl } from '../gateway-base-url'

export type JiraAvatarImageSource = {
  kind: 'avatar'
  id: string
  url: string
}

export function jiraAvatarImageSource(
  site: JiraSite,
  avatarUrl: string,
  userKey?: string,
  login?: string
): JiraAvatarImageSource | null {
  if (isJiraGatewayBaseUrl(site.apiBaseUrl)) {
    return null
  }
  const base = URL.parse(site.siteUrl)
  const url = URL.parse(avatarUrl, `${site.siteUrl}/`)
  if (!base || !url || url.origin !== base.origin || url.username || url.password || url.hash) {
    return null
  }
  const contextPath = base.pathname.replace(/\/$/, '')
  if (url.pathname !== `${contextPath}/secure/useravatar`) {
    return null
  }
  // Some Data Center servers serve a default icon for the key but the photo for the login.
  if (
    site.authType === 'server' &&
    userKey &&
    login &&
    login !== userKey &&
    url.searchParams.getAll('ownerId').length === 1 &&
    url.searchParams.get('ownerId') === userKey
  ) {
    url.searchParams.set('ownerId', login)
  }
  if (url.href.length > 4096) {
    return null
  }
  return { kind: 'avatar', id: `avatar:${url.href}`, url: url.href }
}
