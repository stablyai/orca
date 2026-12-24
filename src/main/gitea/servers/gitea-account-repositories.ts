import type { GiteaAccountRepository } from '../../../shared/gitea/gitea-types'
import { getGiteaAuthConfig } from '../auth-config'
import { giteaGetJsonAtBase } from '../requests/gitea-request'
import { getServerTokens, giteaApiBaseKey } from './gitea-server-store'

const PAGE_LIMIT = 50
const MAX_PAGES = 10
const PAGE_TIMEOUT_MS = 15_000

type RawGiteaAccountRepository = {
  full_name?: string | null
  clone_url?: string | null
  description?: string | null
  private?: boolean | null
  updated_at?: string | null
}

type AccountCredential = { apiBaseUrl: string; token: string }

async function accountCredentials(): Promise<AccountCredential[]> {
  const env = getGiteaAuthConfig()
  const stored = await getServerTokens()
  const credentials = [
    ...(env.apiBaseUrl && env.token ? [{ apiBaseUrl: env.apiBaseUrl, token: env.token }] : []),
    ...stored.map(({ server, token }) => ({ apiBaseUrl: server.apiBaseUrl, token }))
  ]
  const seen = new Set<string>()
  return credentials.filter(({ apiBaseUrl }) => {
    const key = giteaApiBaseKey(apiBaseUrl) ?? apiBaseUrl
    return seen.has(key) ? false : Boolean(seen.add(key))
  })
}

async function readAccountRepositories(
  credential: AccountCredential
): Promise<RawGiteaAccountRepository[]> {
  const rows: RawGiteaAccountRepository[] = []
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const batch = await giteaGetJsonAtBase<RawGiteaAccountRepository[]>(
      credential.apiBaseUrl,
      '/user/repos',
      {
        searchParams: { limit: PAGE_LIMIT, page },
        token: credential.token,
        timeoutMs: PAGE_TIMEOUT_MS
      },
      // A failed page must not end the listing as if it were the last one.
      true
    )
    // Why: servers may cap the page size below the requested limit, so only an empty page ends the listing.
    if (!Array.isArray(batch) || batch.length === 0) {
      break
    }
    rows.push(...batch)
  }
  return rows
}

/** Repositories the connected accounts can clone, most recently updated first. */
export async function listGiteaAccountRepositories(): Promise<GiteaAccountRepository[]> {
  const credentials = await accountCredentials()
  const listings = await Promise.allSettled(credentials.map(readAccountRepositories))
  // A server whose listing failed contributes nothing rather than a cut-off list; only when every
  // server failed does the picker get the error instead of looking like an empty account.
  const failure = listings.find((listing) => listing.status === 'rejected')
  if (failure && listings.every((listing) => listing.status === 'rejected')) {
    throw failure.reason
  }
  const rows = listings.flatMap((listing) => (listing.status === 'fulfilled' ? listing.value : []))
  const seen = new Set<string>()
  return rows
    .toSorted((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))
    .flatMap((raw) => {
      const fullName = raw.full_name?.trim() ?? ''
      const cloneUrl = raw.clone_url?.trim() ?? ''
      if (!fullName || !cloneUrl || seen.has(cloneUrl)) {
        return []
      }
      seen.add(cloneUrl)
      return [
        {
          fullName,
          cloneUrl,
          description: raw.description?.trim() || null,
          isPrivate: raw.private === true
        }
      ]
    })
}
