export type GiteaAuthConfig = {
  apiBaseUrl: string | null
  token: string | null
}

let giteaApiBaseUrlResolver: (() => string | null | undefined) | null = null

export function setGiteaApiBaseUrlResolver(
  resolver: (() => string | null | undefined) | null
): void {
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

export function getGiteaAuthConfig(): GiteaAuthConfig {
  const configured =
    giteaEnvValue('ORCA_GITEA_API_BASE_URL') ?? (giteaApiBaseUrlResolver?.()?.trim() || null)
  const apiBaseUrl =
    configured && isHttpOrHttpsUrl(configured) ? normalizeGiteaApiBaseUrl(configured) : null
  return {
    apiBaseUrl,
    token: giteaEnvValue('ORCA_GITEA_TOKEN')
  }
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
