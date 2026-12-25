import { requestJsonAtBase } from './api-request'
import { getGiteaAuthSnapshot, type GiteaAuthConfig } from './auth-config'
import { getServerTokens } from './servers/gitea-server-store'

export type GiteaAuthStatus = {
  configured: boolean
  authenticated: boolean
  account: string | null
  baseUrl: string | null
  baseUrlFromEnv?: boolean
  tokenConfigured: boolean
  /** The login shell was still starting, so its exports are missing here: ask again. */
  loginShellPending?: boolean
}

export async function getGiteaAuthStatus(): Promise<GiteaAuthStatus> {
  const { config, firstRun } = await getGiteaAuthSnapshot()
  const status = await probeGiteaAuth(config)
  return firstRun ? { ...status, loginShellPending: true } : status
}

async function probeGiteaAuth(config: GiteaAuthConfig): Promise<GiteaAuthStatus> {
  const tokenConfigured = config.token !== null
  const baseUrlFromEnv = config.apiBaseUrlFromEnv === true
  if (!config.apiBaseUrl) {
    // A token without a server URL is never sent, so only saved servers can authenticate.
    const saved = await savedServerAuthStatus()
    return saved.configured
      ? { ...saved, baseUrlFromEnv }
      : { ...saved, baseUrlFromEnv, tokenConfigured }
  }
  if (!tokenConfigured) {
    const version = await requestJsonAtBase<{ version?: string }>(config.apiBaseUrl, '/version', {
      timeoutMs: 4000,
      authConfig: config
    })
    return {
      configured: version !== null,
      authenticated: false,
      account: null,
      baseUrl: config.apiBaseUrl,
      baseUrlFromEnv,
      tokenConfigured
    }
  }
  const user = await requestJsonAtBase<{
    login?: string | null
    username?: string | null
    full_name?: string | null
  }>(config.apiBaseUrl, '/user', { timeoutMs: 4000, authConfig: config })
  return {
    configured: true,
    authenticated: user !== null,
    account: user?.login ?? user?.username ?? user?.full_name ?? null,
    baseUrl: config.apiBaseUrl,
    baseUrlFromEnv,
    tokenConfigured
  }
}

// Servers connected in Settings authenticate when their token was verified at connect time.
async function savedServerAuthStatus(): Promise<GiteaAuthStatus> {
  const server = (await getServerTokens().catch(() => []))[0]?.server
  return {
    configured: Boolean(server),
    authenticated: Boolean(server),
    account: server?.account ?? null,
    baseUrl: server?.baseUrl ?? null,
    tokenConfigured: Boolean(server)
  }
}
