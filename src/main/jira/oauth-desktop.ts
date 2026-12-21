import { randomUUID } from 'node:crypto'
import { requireEncryptedSecretStore } from '../credentials/project-secrets/project-secret-sealing'
import { authorizeJiraOAuth } from './oauth-broker'
import type { JiraOAuthConfig } from './oauth-environment'
import { createJiraOAuthGrants, jiraOAuthProfileDirectory } from './oauth-grants'
import { jiraOAuthSite } from './oauth-site'
import { jiraRequest } from './authenticated-request'
import { toViewer } from './site-identity'
import type { JiraSite } from '../../shared/jira/jira-types'

function createDesktopJiraOAuth(
  profile: string,
  config: JiraOAuthConfig | null,
  enabled: () => boolean,
  open: (url: string) => Promise<void>,
  signal: AbortSignal
) {
  if (!config) {
    return null
  }
  const grants = createJiraOAuthGrants(jiraOAuthProfileDirectory(profile), config)
  type Pending = {
    ticket: string
    replaceableSiteIds: string[]
    tokens: Awaited<ReturnType<typeof authorizeJiraOAuth>>
    resources: Awaited<ReturnType<typeof grants.resources>>
  }
  let pending: Pending | null = null
  let busy = false

  return {
    ...grants,
    async start(existing: JiraSite[]) {
      if (!enabled() || busy) {
        throw new Error('Jira OAuth is unavailable or a sign-in is already in progress.')
      }
      try {
        requireEncryptedSecretStore()
      } catch {
        throw new Error(
          'Jira OAuth requires protected credential storage. Use an API token instead.'
        )
      }
      busy = true
      pending = null
      try {
        const tokens = await authorizeJiraOAuth(config, grants.broker, open, signal)
        const resources = await grants.resources(tokens.accessToken)
        const ticket = randomUUID()
        pending = {
          tokens,
          resources,
          ticket,
          replaceableSiteIds: existing
            .filter(
              (site) =>
                site.authType !== 'server' &&
                resources.some((resource) => resource.url === site.siteUrl)
            )
            .map((site) => site.id)
        }
        setTimeout(() => {
          if (pending?.ticket === ticket) {
            pending = null
          }
        }, 5 * 60_000).unref()
        return {
          ticket,
          sites: resources.map((resource) => ({
            ...resource,
            replacesToken: existing.some(
              (site) =>
                pending?.replaceableSiteIds.includes(site.id) && site.siteUrl === resource.url
            )
          }))
        }
      } finally {
        busy = false
      }
    },
    async finish(ticket: string, ids: string[]) {
      const chosen = pending
      if (!enabled() || !chosen || chosen.ticket !== ticket || busy) {
        throw new Error('Start Jira sign-in again to choose sites.')
      }
      const resources = chosen.resources.filter((site) => ids.includes(site.id))
      if (!resources.length) {
        throw new Error('Choose at least one Jira site.')
      }
      pending = null
      busy = true
      try {
        return {
          tokens: chosen.tokens,
          replaceableSiteIds: chosen.replaceableSiteIds,
          sites: await Promise.all(
            resources.map(async (resource) => {
              const data = await jiraRequest<Record<string, unknown>>(
                {
                  site: {
                    ...jiraOAuthSite(resource, { accountId: '', displayName: '', email: null }),
                    authType: 'oauth'
                  },
                  authorization: '',
                  tokenProvider: {
                    authorization: async () => `Bearer ${chosen.tokens.accessToken}`
                  }
                },
                '/rest/api/3/myself'
              )
              const viewer = toViewer(data, '')
              if (!viewer.accountId) {
                throw new Error('Atlassian did not report a Jira account.')
              }
              return jiraOAuthSite(resource, viewer)
            })
          )
        }
      } finally {
        busy = false
      }
    }
  }
}

let desktopOAuth: ReturnType<typeof createDesktopJiraOAuth> = null

export function installDesktopJiraOAuth(
  ...args: Parameters<typeof createDesktopJiraOAuth>
): () => void {
  const owner = createDesktopJiraOAuth(...args)
  desktopOAuth = owner
  const timer = owner
    ? setInterval(() => {
        void owner.refreshDue().catch(() => {})
      }, 30_000).unref()
    : undefined
  return () => {
    clearInterval(timer)
    desktopOAuth = null
  }
}

export function getDesktopJiraOAuth() {
  return desktopOAuth
}
