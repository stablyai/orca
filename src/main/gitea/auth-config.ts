import {
  captureLoginShellEnvironment,
  type LoginShellEnvironmentCapture
} from '../shell-environment/login-shell-environment'

const TOKEN_VARIABLE = 'ORCA_GITEA_TOKEN'
const SERVER_URL_VARIABLE = 'ORCA_GITEA_API_BASE_URL'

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

function environmentValue(environment: NodeJS.ProcessEnv, name: string): string | null {
  const value = environment[name]?.trim() ?? ''
  return value.length > 0 ? value : null
}

/**
 * The one environment to read the token and server URL from, so they stay a pair: Orca's own, else the login shell's, whose exports a Dock start lacks.
 * Never waits for the shell; `firstRun` is set while it has not answered yet.
 */
async function credentialEnvironment(): Promise<
  Pick<LoginShellEnvironmentCapture, 'env' | 'firstRun'>
> {
  // Windows starts desktop apps with the user's variables, so it needs no shell profile.
  if (process.platform === 'win32' || environmentValue(process.env, TOKEN_VARIABLE) !== null) {
    return { env: process.env }
  }
  // Runs the shell only if nothing has yet: no other startup step is sure to.
  void captureLoginShellEnvironment()
  return captureLoginShellEnvironment({ cachedOnly: true })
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

function validApiBaseUrl(serverUrl: string | null): string | null {
  return serverUrl && isHttpOrHttpsUrl(serverUrl) ? normalizeGiteaApiBaseUrl(serverUrl) : null
}

function readResolvedGiteaApiBaseUrl(): string | null {
  const raw = giteaApiBaseUrlResolver?.()
  if (typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

export async function getGiteaAuthConfig(): Promise<GiteaAuthConfig> {
  return (await getGiteaAuthSnapshot()).config
}

/** What is known now; `firstRun` is set while a login shell that may bring the token is still starting. */
export async function getGiteaAuthSnapshot(): Promise<{
  config: GiteaAuthConfig
  firstRun?: Promise<unknown>
}> {
  const { env, firstRun } = await credentialEnvironment()
  return { config: giteaAuthConfigFrom(env), firstRun }
}

function giteaAuthConfigFrom(environment: NodeJS.ProcessEnv): GiteaAuthConfig {
  const envUrl = environmentValue(environment, SERVER_URL_VARIABLE)
  return {
    apiBaseUrl: validApiBaseUrl(envUrl ?? readResolvedGiteaApiBaseUrl()),
    apiBaseUrlFromEnv: envUrl !== null,
    token: environmentValue(environment, TOKEN_VARIABLE)
  }
}

function sameHostname(configuredUrl: string, repoApiBaseUrl: string): boolean {
  try {
    return new URL(configuredUrl).hostname === new URL(repoApiBaseUrl).hostname
  } catch {
    return false
  }
}

/** The configured server URL on the same host as `repoApiBaseUrl`, if any. */
export async function configuredGiteaApiBaseUrlForHost(
  repoApiBaseUrl: string
): Promise<string | null> {
  const { apiBaseUrl } = await getGiteaAuthConfig()
  // An environment URL for another host must not hide the Settings URL of this one.
  const candidates = [
    validApiBaseUrl(environmentValue(process.env, SERVER_URL_VARIABLE)),
    apiBaseUrl,
    validApiBaseUrl(readResolvedGiteaApiBaseUrl())
  ]
  return candidates.find((url) => url && sameHostname(url, repoApiBaseUrl)) ?? null
}

/**
 * ORCA_GITEA_API_BASE_URL in Orca's own environment keeps its documented process-wide
 * reach for uninferable remotes. A server URL from the login shell or Settings only
 * reroutes same-host repos whose SSH/scp remote could not state scheme, port, or
 * subpath, so neither a repo on another host (STA-21656) nor an explicit HTTP(S)
 * remote of a colocated instance on the same hostname (STA-21868) is read from or
 * written to through the configured server.
 */
export async function giteaApiBaseUrlForRepo(repo: {
  apiBaseUrl: string
  explicitHttpRemote?: boolean
}): Promise<string> {
  const ownUrl = environmentValue(process.env, SERVER_URL_VARIABLE)
  if (ownUrl) {
    return validApiBaseUrl(ownUrl) ?? repo.apiBaseUrl
  }
  if (repo.explicitHttpRemote) {
    return repo.apiBaseUrl
  }
  return (await configuredGiteaApiBaseUrlForHost(repo.apiBaseUrl)) ?? repo.apiBaseUrl
}

function hasEncodedPathTraversal(pathname: string): boolean {
  for (const segment of pathname.split('/')) {
    if (!segment) {
      continue
    }
    let decoded: string
    try {
      decoded = decodeURIComponent(segment)
    } catch {
      return true
    }
    if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\')) {
      return true
    }
  }
  return false
}

function giteaInstanceBasePath(pathname: string): string {
  return pathname.replace(/\/+$/, '').replace(/\/api\/v1$/i, '')
}

// Require a configured Gitea server URL (ORCA_GITEA_API_BASE_URL or Settings) matching both origin and base-path prefix so untrusted remotes cannot harvest ORCA_GITEA_TOKEN.
export function giteaAuthHeadersForBaseUrl(
  baseUrl: string,
  config: GiteaAuthConfig
): Record<string, string> {
  // Node's fetch quotes a header value with a line break in its error, and that error is logged.
  if (!config.token || /[\r\n]/.test(config.token) || !config.apiBaseUrl) {
    return null
  }
  try {
    const target = new URL(baseUrl)
    const configured = new URL(config.apiBaseUrl)
    if (
      (target.protocol !== 'http:' && target.protocol !== 'https:') ||
      target.origin !== configured.origin ||
      target.username !== '' ||
      target.password !== '' ||
      hasEncodedPathTraversal(target.pathname)
    ) {
      return {}
    }
    const configuredBase = giteaInstanceBasePath(configured.pathname)
    const targetBase = giteaInstanceBasePath(target.pathname)
    const pathMatches =
      configuredBase === '' ||
      targetBase === configuredBase ||
      targetBase.startsWith(`${configuredBase}/`)
    return pathMatches ? { Authorization: `token ${config.token}` } : {}
  } catch {
    return null
  }
}
