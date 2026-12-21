import { createHash, randomUUID } from 'node:crypto'
import { readFile, readdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import type { JiraSite } from '../../shared/jira/jira-types'
import { inCredentialFileOrder, stageCredentialFile } from '../credentials/credential-file-io'
import { requireEncryptedSecretStore } from '../credentials/project-secrets/project-secret-sealing'
import { createHostOAuthRefresher, type HostOAuthRefreshed } from '../host-oauth/host-oauth-refresh'
import { isJiraGatewayBaseUrl } from './gateway-base-url'
import { createDirectJiraOAuthBroker } from './oauth-broker'
import type { JiraOAuthConfig } from './oauth-environment'
import { JiraApiError } from './jira-api-error'

const grantSchema = z.object({
  version: z.literal(1),
  clientId: z.string().min(1),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresAt: z.number(),
  scope: z.string().optional(),
  ended: z.boolean().optional(),
  refreshAttemptedAt: z.number().optional(),
  sites: z.array(
    z.object({
      id: z.string(),
      siteUrl: z.string(),
      email: z.string(),
      cloudId: z.string(),
      displayName: z.string(),
      accountId: z.string(),
      apiBaseUrl: z.string().refine(isJiraGatewayBaseUrl),
      oauthStatus: z.literal('inaccessible').optional()
    })
  )
})

type Grant = z.infer<typeof grantSchema>
export type JiraOAuthResource = { id: string; url: string; name: string }

export function jiraOAuthProfileDirectory(profile: string, home = homedir()): string {
  const path = resolve(profile)
  const key = createHash('sha256')
    .update(process.platform === 'win32' ? path.toLowerCase() : path)
    .digest('hex')
  return join(home, '.orca', 'jira-oauth', key)
}

const resourcesSchema = z.array(
  z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]+$/),
    url: z.string(),
    name: z.string(),
    scopes: z.array(z.string())
  })
)

export function createJiraOAuthGrants(
  directory: string,
  config: JiraOAuthConfig,
  request: typeof fetch = fetch
) {
  const broker = createDirectJiraOAuthBroker(config, request)
  const retryAfter = new Map<string, number>()
  const pathFor = (id: string) => join(directory, `${id}.enc`)

  async function read(id: string): Promise<Grant | null> {
    const buffer = await readFile(pathFor(id)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return null
      }
      throw error
    })
    if (!buffer) {
      return null
    }
    const store = requireEncryptedSecretStore()
    const json = store.decryptStringAsync
      ? await store.decryptStringAsync(buffer, 'electron-sync')
      : store.decryptString(buffer)
    return grantSchema.parse(JSON.parse(json))
  }

  async function write(id: string, grant: Grant): Promise<void> {
    const store = requireEncryptedSecretStore()
    const json = JSON.stringify(grant)
    const sealed = store.encryptStringAsync
      ? await store.encryptStringAsync(json, 'electron-sync')
      : store.encryptString(json)
    await stageCredentialFile(pathFor(id), sealed, {
      createDirectory: true,
      durable: true,
      requirePrivateWindowsFile: true
    })
  }

  async function update(
    id: string,
    original: Grant,
    next: (current: Grant) => Grant
  ): Promise<void> {
    await inCredentialFileOrder(pathFor(id), async () => {
      const current = await read(id)
      if (current && !current.ended && current.refreshToken === original.refreshToken) {
        await write(id, next(current))
      }
    })
  }

  async function resources(accessToken: string): Promise<JiraOAuthResource[]> {
    const response = await request('https://api.atlassian.com/oauth/token/accessible-resources', {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000)
    })
    if (!response.ok) {
      throw new Error('Could not load Jira sites from Atlassian.')
    }
    return resourcesSchema.parse(await response.json()).flatMap(({ id, name, url, scopes }) => {
      if (!scopes.some((scope) => scope.includes(':jira') || scope.endsWith(':jira-software'))) {
        return []
      }
      try {
        const site = new URL(url)
        return site.protocol === 'https:' && !site.username && !site.password
          ? [{ id, name, url: site.origin }]
          : []
      } catch {
        return []
      }
    })
  }

  const refresher = createHostOAuthRefresher({
    tokenUrl: 'https://auth.atlassian.com/oauth/token',
    refreshAheadMs: 5 * 60_000,
    rotates: true,
    async requestRefresh(id, grant, signal) {
      const allowed = await inCredentialFileOrder(pathFor(id), async () => {
        const current = await read(id)
        if (!current || current.ended || current.refreshToken !== grant.refreshToken) {
          return false
        }
        const now = Date.now()
        if (current.refreshAttemptedAt && now - current.refreshAttemptedAt >= 9 * 60_000) {
          await write(id, { ...current, ended: true })
          return false
        }
        if (!current.refreshAttemptedAt) {
          await write(id, { ...current, refreshAttemptedAt: now })
        }
        return true
      })
      if (!allowed) {
        throw new Error('Jira refresh is no longer available.')
      }
      return broker.refresh(grant.refreshToken, signal)
    },
    read,
    grantOf: (grant) => (grant.ended || grant.clientId !== config.clientId ? null : grant),
    save: async (id, grant, refreshed) => {
      await update(id, grant, (current) => ({
        ...current,
        ...refreshed,
        refreshAttemptedAt: undefined,
        expiresAt: Math.min(refreshed.expiresAt, Date.now() + config.maxTokenSeconds * 1000)
      }))
      const available = await resources(refreshed.accessToken).catch(() => null)
      if (available) {
        await update(id, { ...grant, ...refreshed }, (current) => ({
          ...current,
          sites: current.sites.map((site) => ({
            ...site,
            oauthStatus: available.some((resource) => resource.id === site.cloudId)
              ? undefined
              : 'inaccessible'
          }))
        }))
      }
    },
    ended: (id, grant) => update(id, grant, (current) => ({ ...current, ended: true }))
  })

  async function refresh(id: string, force: boolean): Promise<void> {
    if ((retryAfter.get(id) ?? 0) > Date.now()) {
      return
    }
    const outcome = await refresher.refresh(id, undefined, force)
    if (outcome === 'offline') {
      retryAfter.set(id, Date.now() + 15_000)
    } else {
      retryAfter.delete(id)
    }
  }

  async function grantIds(): Promise<string[]> {
    const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return []
      }
      throw error
    })
    return files
      .filter((file) => /^[a-f0-9-]{36}\.enc$/.test(file))
      .map((file) => file.slice(0, -4))
  }

  function requireUsable(grant: Grant | null): Grant {
    if (!grant || grant.ended || grant.clientId !== config.clientId) {
      throw new JiraApiError('Sign in again to Jira.', 401)
    }
    return grant
  }

  return {
    broker,
    resources,
    async selection(): Promise<string | null> {
      return readFile(join(directory, 'selection'), 'utf8').catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') {
            return null
          }
          throw error
        }
      )
    },
    async select(id: string): Promise<void> {
      await stageCredentialFile(join(directory, 'selection'), id, { createDirectory: true })
    },
    async refreshDue(): Promise<void> {
      await Promise.allSettled((await grantIds()).map((id) => refresh(id, false)))
    },
    async sites(): Promise<JiraSite[]> {
      return (
        await Promise.all(
          (await grantIds()).map(async (id) => {
            const grant = await read(id)
            return (
              grant?.sites.map(({ cloudId: _cloudId, ...site }): JiraSite => ({
                ...site,
                authType: 'oauth',
                oauthGrantId: id,
                oauthStatus:
                  grant.ended || grant.clientId !== config.clientId
                    ? 'sign-in-again'
                    : site.oauthStatus
              })) ?? []
            )
          })
        )
      ).flat()
    },
    async add(tokens: HostOAuthRefreshed, sites: Grant['sites']): Promise<void> {
      await write(randomUUID(), { version: 1, clientId: config.clientId, ...tokens, sites })
    },
    async remove(id: string, siteId?: string): Promise<void> {
      await inCredentialFileOrder(pathFor(id), async () => {
        const current = await read(id)
        if (!current) {
          return
        }
        const sites = siteId ? current.sites.filter((site) => site.id !== siteId) : []
        if (sites.length) {
          await write(id, { ...current, sites })
        } else {
          await unlink(pathFor(id))
          retryAfter.delete(id)
        }
      })
    },
    async authorization(site: JiraSite, failedAuthorization?: string): Promise<string> {
      const id = site.oauthGrantId
      if (!id || !/^[a-f0-9-]{36}$/.test(id)) {
        throw new JiraApiError('Invalid Jira OAuth grant.')
      }
      let grant = requireUsable(await read(id))
      if (!failedAuthorization || failedAuthorization === `Bearer ${grant.accessToken}`) {
        await refresh(id, failedAuthorization !== undefined)
        grant = requireUsable(await read(id))
      }
      const currentSite = grant.sites.find(
        (entry) => entry.id === site.id && entry.apiBaseUrl === site.apiBaseUrl
      )
      if (!currentSite || currentSite.oauthStatus === 'inaccessible') {
        throw new JiraApiError('This site is no longer accessible to your Atlassian account.', 403)
      }
      if (grant.expiresAt <= Date.now() || failedAuthorization === `Bearer ${grant.accessToken}`) {
        throw new JiraApiError('Could not refresh Jira sign-in. Try again shortly.', 503)
      }
      return `Bearer ${grant.accessToken}`
    },
    async markEnded(site: JiraSite, authorization: string): Promise<void> {
      const id = site.oauthGrantId
      if (id && /^[a-f0-9-]{36}$/.test(id)) {
        const current = await read(id)
        if (current && authorization === `Bearer ${current.accessToken}`) {
          await update(id, current, (grant) => ({ ...grant, ended: true }))
        }
      }
    }
  }
}
