export type GiteaAuthConfig = {
  apiBaseUrl: string | null
  apiBaseUrlFromEnv?: boolean
  token: string | null
}

// Why unknown: the resolver reads persisted settings, which a hand-edited or older profile can fill with any JSON value.
let giteaApiBaseUrlResolver: (() => unknown) | null = null

export function setGiteaApiBaseUrlResolver(resolver: (() => unknown) | null): void {
  giteaApiBaseUrlResolver = resolver
}

export function giteaEnvValue(name: string): string | null {
  const value = process.env[name]?.trim() ?? ''
  return value.length > 0 ? value : null
}

export function normalizeGiteaApiBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  return /\/api\/v1$/i.test(trimmed) ? trimmed : `${trimmed}/api/v1`
}

function isHttpOrHttpsUrl(rawUrl: string): boolean {
  try {
    const { protocol } = new URL(rawUrl)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

function readResolvedGiteaApiBaseUrl(): string | null {
  const raw = giteaApiBaseUrlResolver?.()
  if (typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function getGiteaAuthConfig(): GiteaAuthConfig {
  const envUrl = giteaEnvValue('ORCA_GITEA_API_BASE_URL')
  const configured = envUrl ?? readResolvedGiteaApiBaseUrl()
  const apiBaseUrl =
    configured && isHttpOrHttpsUrl(configured) ? normalizeGiteaApiBaseUrl(configured) : null
  return {
    apiBaseUrl,
    apiBaseUrlFromEnv: envUrl !== null,
    token: giteaEnvValue('ORCA_GITEA_TOKEN')
  }
}

function sameHostname(configuredUrl: string, repoApiBaseUrl: string): boolean {
  try {
    return new URL(configuredUrl).hostname === new URL(repoApiBaseUrl).hostname
  } catch {
    return false
  }
}

/**
 * ORCA_GITEA_API_BASE_URL keeps its documented process-wide reach for uninferable
 * remotes; the Settings server URL only reroutes same-host repos whose SSH/scp
 * remote could not state scheme, port, or subpath, so neither a repo on another
 * host (STA-21656) nor an explicit HTTP(S) remote of a colocated instance on the
 * same hostname (STA-21868) is read from or written to through the configured
 * server.
 */
export function giteaApiBaseUrlForRepo(repo: {
  apiBaseUrl: string
  explicitHttpRemote?: boolean
}): string {
  const env = giteaEnvValue('ORCA_GITEA_API_BASE_URL')
  if (env) {
    return isHttpOrHttpsUrl(env) ? normalizeGiteaApiBaseUrl(env) : repo.apiBaseUrl
  }
  if (repo.explicitHttpRemote) {
    return repo.apiBaseUrl
  }
  const settings = readResolvedGiteaApiBaseUrl()
  return settings && isHttpOrHttpsUrl(settings) && sameHostname(settings, repo.apiBaseUrl)
    ? normalizeGiteaApiBaseUrl(settings)
    : repo.apiBaseUrl
}

// Require a configured Gitea server URL (ORCA_GITEA_API_BASE_URL or Settings) matching the request origin so untrusted remotes cannot harvest ORCA_GITEA_TOKEN.
export function giteaAuthHeadersForBaseUrl(
  baseUrl: string,
  config: GiteaAuthConfig = getGiteaAuthConfig()
): Record<string, string> {
  if (!config.token || !config.apiBaseUrl) {
    return {}
  }
  try {
    const target = new URL(baseUrl)
    const configured = new URL(config.apiBaseUrl)
    return (target.protocol === 'http:' || target.protocol === 'https:') &&
      target.origin === configured.origin
      ? { Authorization: `token ${config.token}` }
      : {}
  } catch {
    return {}
  }
}
