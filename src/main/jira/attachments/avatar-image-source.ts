import type { JiraSite } from '../../../shared/jira/jira-types'
import { isJiraGatewayBaseUrl } from '../gateway-base-url'

export type JiraAvatarImageSource = {
  id: string
  urls: string[]
}

export function jiraAvatarImageSource(
  site: JiraSite,
  avatarUrl: string,
  username?: string
): JiraAvatarImageSource | null {
  if (avatarUrl.length > 2048) {
    return null
  }
  const base = URL.parse(site.siteUrl)
  const url = URL.parse(avatarUrl, `${site.siteUrl}/`)
  if (
    !base ||
    !url ||
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.origin !== base.origin ||
    url.username ||
    url.password ||
    url.hash
  ) {
    return null
  }
  const contextPath = base.pathname.replace(/\/$/, '')
  if (!url.pathname.startsWith(`${contextPath}/`)) {
    return null
  }

  const path = url.pathname.slice(contextPath.length)
  const type = url.searchParams.get('avatarType')
  const userServlet =
    (path === '/secure/useravatar' && (type === null || type === 'user')) ||
    (path === '/secure/viewavatar' && type === 'user')
  const userRest =
    /^\/rest\/api\/[23]\/universal_avatar\/view\/type\/user(?:\/(?:avatar|owner)\/(?:[\w:@.-]|%3A|%40)+)?$/i.test(
      path
    )
  if ((!userServlet || isJiraGatewayBaseUrl(site.apiBaseUrl)) && !userRest) {
    return null
  }
  const queryKeys = userServlet ? ['avatarId', 'avatarType', 'ownerId', 'size'] : ['size']
  for (const key of url.searchParams.keys()) {
    if (!queryKeys.includes(key) || url.searchParams.getAll(key).length !== 1) {
      return null
    }
  }

  const original = url.href
  if (site.authType === 'server' && userServlet && username && url.searchParams.has('ownerId')) {
    // Jira DC can return its default avatar for a user key but resolve the same avatar by login name.
    url.searchParams.set('ownerId', username)
  }
  const urls = url.href === original ? [original] : [url.href, original]
  return { id: `avatar:${url.href}`, urls }
}
