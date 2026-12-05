import { getServerTokens } from './gitea-server-store'

export type GiteaAuthStatus = {
  configured: boolean
  authenticated: boolean
  account: string | null
  baseUrl: string | null
  tokenConfigured: boolean
}

// Servers connected in Settings authenticate when their token was verified at connect time.
export async function savedServerAuthStatus(tokenConfigured: boolean): Promise<GiteaAuthStatus> {
  const saved = await getServerTokens().catch(() => [])
  const first = saved[0]?.server
  return first
    ? {
        configured: true,
        authenticated: true,
        account: first.account,
        baseUrl: first.baseUrl,
        tokenConfigured: true
      }
    : {
        configured: false,
        authenticated: false,
        account: null,
        baseUrl: null,
        tokenConfigured
      }
}
