export type AtomGitAuthConfig = {
  token: string | null
}

export function atomGitEnvValue(name: string): string | null {
  const value = process.env[name]?.trim() ?? ''
  return value.length > 0 ? value : null
}

/**
 * AtomGit personal access token. The OpenAPI (https://docs.atomgit.com) accepts it as
 * `Authorization: Bearer <token>` (recommended, keeps it off the URL), `PRIVATE-TOKEN: <token>`
 * or an `access_token` query parameter.
 */
export function getAtomGitAuthConfig(): AtomGitAuthConfig {
  return {
    token: atomGitEnvValue('ORCA_ATOMGIT_TOKEN')
  }
}

const ATOMGIT_API_BASE_URL = 'https://api.atomgit.com/api/v5'

export function atomGitApiBaseUrl(): string {
  return ATOMGIT_API_BASE_URL
}

// Require the api.atomgit.com origin so untrusted remotes cannot harvest ORCA_ATOMGIT_TOKEN.
export function atomGitAuthHeadersForBaseUrl(baseUrl: string): Record<string, string> {
  const { token } = getAtomGitAuthConfig()
  if (!token) {
    return {}
  }
  try {
    const target = new URL(baseUrl)
    return target.protocol === 'https:' && target.hostname === 'api.atomgit.com'
      ? { Authorization: `Bearer ${token}` }
      : {}
  } catch {
    return {}
  }
}
