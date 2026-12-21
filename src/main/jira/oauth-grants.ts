import { isDefiniteJiraRefreshRefusal, isJiraRefreshConnectFailure } from './oauth-refresh-failure'
import { createJiraOAuthScheduler } from './oauth-scheduler'
import { randomUUID } from 'node:crypto'
import { readFile, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { JiraSite } from '../../shared/jira/jira-types'
import { inCredentialFileOrder, stageCredentialFile } from '../credentials/credential-file-io'
import { requireEncryptedSecretStore } from '../credentials/project-secrets/project-secret-sealing'
import { createHostOAuthRefresher, type HostOAuthRefreshed } from '../host-oauth/host-oauth-refresh'
import { grantSchema, readJiraOAuthResources, type Grant } from './oauth-grant-record'
import { createDirectJiraOAuthBroker } from './oauth-broker'
import type { JiraOAuthConfig } from './oauth-environment'
import { JiraApiError } from './jira-api-error'

const REFRESH_BACKOFF_MS = 15_000

export function createJiraOAuthGrants(
  directory: string,
  config: JiraOAuthConfig,
  request: typeof fetch = fetch
) {
  const broker = createDirectJiraOAuthBroker(config, request)
  const retryAfter = new Map<string, number>()
  const siteRetryAfter = new Map<string, number>()
  const ahead = Math.min(5 * 60_000, config.maxTokenSeconds * 500)
  const scheduler = createJiraOAuthScheduler(async (id) => {
    await refresh(id, false)
    return nextRefresh(id, await read(id))
  })
  function nextRefresh(id: string, grant: Grant | null): number | null {
    return grant && !grant.ended && !grant.refreshUncertain && grant.clientId === config.clientId
      ? Math.max(grant.expiresAt - ahead, retryAfter.get(id) ?? 0)
      : null
  }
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

  const resources = (accessToken: string, signal?: AbortSignal) =>
    readJiraOAuthResources(request, accessToken, signal)

  const refresher = createHostOAuthRefresher({
    tokenUrl: 'https://auth.atlassian.com/oauth/token',
    refreshAheadMs: ahead,
    rotates: true,
    async requestRefresh(id, grant, signal) {
      const attempt = await inCredentialFileOrder(pathFor(id), async () => {
        const current = await read(id)
        if (
          !current ||
          current.ended ||
          current.refreshUncertain ||
          current.refreshToken !== grant.refreshToken
        ) {
          return null
        }
        const now = Date.now()
        if (
          current.refreshAttemptedAt !== undefined &&
          (now < current.refreshAttemptedAt || now - current.refreshAttemptedAt >= 9 * 60_000)
        ) {
          await write(id, { ...current, refreshUncertain: true })
          return null
        }
        const first = current.refreshAttemptedAt === undefined
        if (first) {
          await write(id, { ...current, refreshAttemptedAt: now })
        }
        return { current, first }
      })
      if (!attempt) {
        throw new Error('Jira refresh is no longer available.')
      }
      const clearAttempt = () =>
        update(id, attempt.current, (current) => ({ ...current, refreshAttemptedAt: undefined }))
      try {
        const response = await broker.refresh(grant.refreshToken, signal)
        if (attempt.first && (await isDefiniteJiraRefreshRefusal(response))) {
          await clearAttempt()
        }
        return response
      } catch (error) {
        if (attempt.first && isJiraRefreshConnectFailure(error)) {
          await clearAttempt()
        }
        throw error
      }
    },
    read,
    grantOf: (grant) =>
      grant.ended || grant.refreshUncertain || grant.clientId !== config.clientId ? null : grant,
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
    const outcome = await refresher.refresh(id, { now: () => Date.now(), request }, force)
    if (outcome === 'offline') {
      retryAfter.set(id, Date.now() + REFRESH_BACKOFF_MS)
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
    if (!grant || grant.ended || grant.refreshUncertain || grant.clientId !== config.clientId) {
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
    startScheduling(): () => void {
      return scheduler.start(async () => {
        const ids = await grantIds()
        await Promise.allSettled(
          ids.map(async (id) => scheduler.set(id, nextRefresh(id, await read(id))))
        )
      })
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
                  grant.ended || grant.refreshUncertain || grant.clientId !== config.clientId
                    ? 'sign-in-again'
                    : site.oauthStatus
              })) ?? []
            )
          })
        )
      ).flat()
    },
    async add(tokens: HostOAuthRefreshed, sites: Grant['sites']): Promise<void> {
      const id = randomUUID()
      const grant = { version: 1 as const, clientId: config.clientId, ...tokens, sites }
      await write(id, grant)
      scheduler.set(id, nextRefresh(id, grant))
    },
    async remove(id: string, siteId?: string): Promise<void> {
      await inCredentialFileOrder(pathFor(id), async () => {
        const current = await read(id)
        if (!current) {
          return
        }
        const sites = siteId ? current.sites.filter((site) => site.id !== siteId) : []
        for (const site of current.sites) {
          if (!siteId || site.id === siteId) {
            siteRetryAfter.delete(site.id)
          }
        }
        if (sites.length) {
          await write(id, { ...current, sites })
        } else {
          await unlink(pathFor(id))
          retryAfter.delete(id)
          scheduler.set(id, null)
        }
      })
    },
    async authorization(site: JiraSite, failedAuthorization?: string): Promise<string> {
      const id = site.oauthGrantId
      if (!id || !/^[a-f0-9-]{36}$/.test(id)) {
        throw new JiraApiError('Invalid Jira OAuth grant.')
      }
      let grant = requireUsable(await read(id))
      if (failedAuthorization && (siteRetryAfter.get(site.id) ?? 0) > Date.now()) {
        return failedAuthorization
      }
      if (!failedAuthorization || failedAuthorization === `Bearer ${grant.accessToken}`) {
        if (failedAuthorization) {
          siteRetryAfter.set(site.id, Date.now() + REFRESH_BACKOFF_MS)
        }
        await refresh(id, failedAuthorization !== undefined)
        const latest = await read(id)
        scheduler.set(id, nextRefresh(id, latest))
        grant = requireUsable(latest)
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
    async reconcileRefusedSite(site: JiraSite, authorization: string): Promise<void> {
      const id = site.oauthGrantId
      if (!id || !/^[a-f0-9-]{36}$/.test(id)) {
        return
      }
      const current = await read(id)
      if (!current || authorization !== `Bearer ${current.accessToken}`) {
        return
      }
      const available = await resources(current.accessToken).catch(() => null)
      const refused = current.sites.find((entry) => entry.id === site.id)
      if (available && refused && !available.some((entry) => entry.id === refused.cloudId)) {
        await update(id, current, (grant) => ({
          ...grant,
          sites: grant.sites.map((entry) =>
            entry.id === site.id ? { ...entry, oauthStatus: 'inaccessible' } : entry
          )
        }))
        throw new JiraApiError('This site is no longer accessible to your Atlassian account.', 403)
      }
    }
  }
}
