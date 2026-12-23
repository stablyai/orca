import { readProfileIndexReadOnly } from '../orca-profiles/profile-index-store'
import { randomUUID } from 'node:crypto'
import { requireEncryptedSecretStore } from '../credentials/project-secrets/project-secret-sealing'
import { authorizeJiraOAuth } from './oauth-broker'
import type { JiraOAuthConfig } from './oauth-environment'
import { createJiraOAuthGrants } from './oauth-grants'
import { jiraOAuthProfileDirectory, jiraOAuthSite } from './oauth-site'
import { jiraRequest } from './authenticated-request'
import { toViewer } from './site-identity'
import type { JiraSite } from '../../shared/jira/jira-types'

async function createDesktopJiraOAuth(
  profile: string,
  config: JiraOAuthConfig | null,
  enabled: () => boolean,
  open: (url: string) => Promise<void>,
  signal: AbortSignal
) {
  if (!config) {
    return null
  }
  const profileId = (await readProfileIndexReadOnly(profile))?.activeProfileId
  if (!profileId) {
    return null
  }
  const grants = createJiraOAuthGrants(
    jiraOAuthProfileDirectory(profile, undefined, profileId),
    config
  )
  type Pending = {
    ticket: string
    replaceableSiteIds: string[]
    tokens: Awaited<ReturnType<typeof authorizeJiraOAuth>>
    resources: Awaited<ReturnType<typeof grants.resources>>
  }
  let pending: Pending | null = null
  let busy = false
  let operation: { senderId: number; abort: AbortController } | null = null

  return {
    ...grants,
    cancel(senderId: number) {
      if (operation?.senderId === senderId) {
        operation.abort.abort()
        operation = null
        pending = null
      }
    },
    async start(existing: JiraSite[], senderId: number) {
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
      const abort = new AbortController()
      operation = { senderId, abort }
      const operationSignal = AbortSignal.any([signal, abort.signal])
      pending = null
      try {
        const tokens = await authorizeJiraOAuth(config, grants.broker, open, operationSignal)
        const resources = await grants.resources(tokens.accessToken, operationSignal)
        operationSignal.throwIfAborted()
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
    async finish(ticket: string, ids: string[], senderId: number) {
      const chosen = pending
      if (
        !enabled() ||
        !chosen ||
        chosen.ticket !== ticket ||
        busy ||
        operation?.senderId !== senderId
      ) {
        throw new Error('Start Jira sign-in again to choose sites.')
      }
      const resources = chosen.resources.filter((site) => ids.includes(site.id))
      if (!resources.length) {
        throw new Error('Choose at least one Jira site.')
      }
      const operationSignal = AbortSignal.any([signal, operation.abort.signal])
      pending = null
      busy = true
      try {
        return {
          signal: operationSignal,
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
                '/rest/api/3/myself',
                { signal: operationSignal }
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

let desktopOAuth: Awaited<ReturnType<typeof createDesktopJiraOAuth>> = null

export async function installDesktopJiraOAuth(
  ...args: Parameters<typeof createDesktopJiraOAuth>
): Promise<() => void> {
  const owner = await createDesktopJiraOAuth(...args)
  const signal = args[4]
  if (!owner || signal.aborted) {
    return () => {}
  }
  desktopOAuth = owner
  const stopScheduling = owner.startScheduling()
  return () => {
    stopScheduling()
    if (desktopOAuth === owner) {
      desktopOAuth = null
    }
  }
}

export function getDesktopJiraOAuth() {
  return desktopOAuth
}
