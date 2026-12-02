export type GiteaAuthConfig = {
  apiBaseUrl: string | null
  token: string | null
}

export function giteaEnvValue(name: string): string | null {
  const value = process.env[name]?.trim() ?? ''
  return value.length > 0 ? value : null
}

export function normalizeGiteaApiBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  return /\/api\/v1$/i.test(trimmed) ? trimmed : `${trimmed}/api/v1`
}

export function getGiteaAuthConfig(): GiteaAuthConfig {
  const apiBaseUrl = giteaEnvValue('ORCA_GITEA_API_BASE_URL')
  return {
    apiBaseUrl: apiBaseUrl ? normalizeGiteaApiBaseUrl(apiBaseUrl) : null,
    token: giteaEnvValue('ORCA_GITEA_TOKEN')
  }
}

// Require an explicit ORCA_GITEA_API_BASE_URL matching the request origin so untrusted remotes cannot harvest ORCA_GITEA_TOKEN.
export function giteaAuthHeadersForBaseUrl(
  baseUrl: string,
  config: GiteaAuthConfig = getGiteaAuthConfig()
): Record<string, string> {
  if (!config.token || !config.apiBaseUrl) {
    return {}
  }
  try {
    return new URL(baseUrl).origin === new URL(config.apiBaseUrl).origin
      ? { Authorization: `token ${config.token}` }
      : {}
  } catch {
    return {}
  }
}
