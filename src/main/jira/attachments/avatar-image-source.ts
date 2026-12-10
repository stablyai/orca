import type { JiraSite } from '../../../shared/jira/jira-types'
import { isJiraGatewayBaseUrl } from '../gateway-base-url'

export type JiraAvatarImageSource = {
  kind: 'avatar'
  id: string
  url: string
}

export function jiraAvatarImageSource(
  site: JiraSite,
  avatarUrl: string
): JiraAvatarImageSource | null {
  if (isJiraGatewayBaseUrl(site.apiBaseUrl)) {
    return null
  }
  const base = URL.parse(site.siteUrl)
  const url = URL.parse(avatarUrl, `${site.siteUrl}/`)
  if (!base || !url || url.origin !== base.origin) {
    return null
  }
  const contextPath = base.pathname.replace(/\/$/, '')
  if (url.pathname !== `${contextPath}/secure/useravatar`) {
    return null
  }
  return { kind: 'avatar', id: `avatar:${url.href}`, url: url.href }
}
