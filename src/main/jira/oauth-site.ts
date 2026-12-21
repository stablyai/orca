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
