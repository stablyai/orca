import { readFile } from 'node:fs/promises'
import { stageCredentialFile } from '../credentials/credential-file-io'
import { requireEncryptedSecretStore } from '../credentials/project-secrets/project-secret-sealing'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isJiraGatewayBaseUrl } from './gateway-base-url'

export const grantSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    clientId: z.string().min(1),
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1),
    expiresAt: z.number(),
    scope: z.string().optional(),
    ended: z.boolean().optional(),
    refreshUncertain: z.boolean().optional(),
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
)

export type Grant = z.infer<typeof grantSchema>
export type JiraOAuthResource = { id: string; url: string; name: string }

const resourcesSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      id: z.string().regex(/^[A-Za-z0-9_-]+$/),
      url: z.string(),
      name: z.string(),
      scopes: z.array(z.string())
    })
  )
)

export async function readJiraOAuthResources(
  request: typeof fetch,
  accessToken: string,
  signal?: AbortSignal
): Promise<JiraOAuthResource[]> {
  const response = await request('https://api.atlassian.com/oauth/token/accessible-resources', {
    headers: { Authorization: `Bearer ${accessToken}` },
    redirect: 'error',
    signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])])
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

export async function readJiraOAuthGrant(path: string): Promise<Grant | null> {
  const buffer = await readFile(path).catch((error: NodeJS.ErrnoException) => {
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

export async function writeJiraOAuthGrant(path: string, grant: Grant): Promise<void> {
  const store = requireEncryptedSecretStore()
  const json = JSON.stringify(grant)
  const sealed = store.encryptStringAsync
    ? await store.encryptStringAsync(json, 'electron-sync')
    : store.encryptString(json)
  await stageCredentialFile(path, sealed, {
    createDirectory: true,
    durable: true,
    requirePrivateWindowsFile: true
  })
}
