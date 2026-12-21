import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { jiraGatewayBaseUrl } from './gateway-base-url'
import type { JiraOAuthResource } from './oauth-grant-record'

export function jiraOAuthSite(
  resource: JiraOAuthResource,
  viewer: { accountId: string; displayName: string; email: string | null }
) {
  return {
    id: `oauth-${randomUUID()}`,
    cloudId: resource.id,
    siteUrl: resource.url,
    apiBaseUrl: jiraGatewayBaseUrl(resource.id),
    email: viewer.email ?? '',
    displayName: viewer.displayName,
    accountId: viewer.accountId
  }
}

export function jiraOAuthProfileDirectory(
  profile: string,
  home = homedir(),
  profileId = 'local-default'
): string {
  const path = resolve(profile)
  const key = createHash('sha256')
    .update(process.platform === 'win32' ? path.toLowerCase() : path)
    .update(`\0${profileId}`)
    .digest('hex')
  return join(home, '.orca', 'jira-oauth', key)
}
