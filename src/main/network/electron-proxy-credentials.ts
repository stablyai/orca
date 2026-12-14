import { normalizeProxyUrl } from '../../shared/network/network-proxy'
import type { ProxySession } from './electron-default-proxy-session'

export type ElectronProxyCredentials = {
  host: string
  port: number
  username: string
  password: string
}

export type ElectronProxyConfig = {
  proxyRules: string
  credentials: ElectronProxyCredentials | null
}

const DEFAULT_PROXY_PORTS: Record<string, number> = {
  'http:': 80,
  'https:': 443,
  'socks:': 1080,
  'socks4:': 1080,
  'socks5:': 1080
}

let proxyCredentialsBySession = new WeakMap<ProxySession, ElectronProxyCredentials>()

function decodeProxyCredential(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function normalizeProxyHost(host: string): string {
  return host.replace(/^\[|\]$/g, '').toLowerCase()
}

export function separateElectronProxyCredentials(proxyUrl: string): ElectronProxyConfig {
  const url = new URL(proxyUrl)
  const hasCredentials = Boolean(url.username || url.password)
  const credentials = hasCredentials
    ? {
        host: normalizeProxyHost(url.hostname),
        port: url.port ? Number(url.port) : (DEFAULT_PROXY_PORTS[url.protocol] ?? 0),
        username: decodeProxyCredential(url.username),
        password: decodeProxyCredential(url.password)
      }
    : null
  url.username = ''
  url.password = ''
  const normalized = normalizeProxyUrl(url.toString())
  return { proxyRules: normalized.ok ? normalized.value : '', credentials }
}

export function haveSameElectronProxyCredentials(
  left: ElectronProxyCredentials | null,
  right: ElectronProxyCredentials | null
): boolean {
  return (
    left?.host === right?.host &&
    left?.port === right?.port &&
    left?.username === right?.username &&
    left?.password === right?.password
  )
}

export function setElectronProxyCredentialsForSession(
  proxySession: ProxySession,
  credentials: ElectronProxyCredentials | null
): void {
  if (credentials) {
    proxyCredentialsBySession.set(proxySession, credentials)
  } else {
    proxyCredentialsBySession.delete(proxySession)
  }
}

export function clearElectronProxyCredentialsForSession(proxySession: ProxySession): void {
  proxyCredentialsBySession.delete(proxySession)
}

export function hasElectronProxyCredentialsForSession(proxySession: ProxySession): boolean {
  return proxyCredentialsBySession.has(proxySession)
}

type ProxyAuthInfo = { isProxy: boolean; host: string; port: number }

export function getElectronProxyCredentialsForChallenge(
  proxySession: ProxySession,
  authInfo: ProxyAuthInfo
): ElectronProxyCredentials | null {
  const credentials = proxyCredentialsBySession.get(proxySession)
  return authInfo.isProxy &&
    credentials?.host === normalizeProxyHost(authInfo.host) &&
    credentials.port === authInfo.port
    ? credentials
    : null
}

export function handleElectronProxyLogin(
  event: { preventDefault(): void },
  webContents: { session: ProxySession } | null,
  _authenticationResponseDetails: unknown,
  authInfo: { isProxy: boolean; host: string; port: number; scheme?: string; realm?: string },
  callback: (username?: string, password?: string) => void,
  defaultProxySession?: ProxySession
): void {
  if (!authInfo.isProxy) {
    return
  }
  const proxySession = webContents?.session ?? defaultProxySession
  if (!proxySession) {
    return
  }
  const credentials = getElectronProxyCredentialsForChallenge(proxySession, authInfo)
  if (!credentials) {
    return
  }
  event.preventDefault()
  callback(credentials.username, credentials.password)
}

type ProxyLoginRequest = {
  on(
    event: 'login',
    listener: (
      authInfo: ProxyAuthInfo,
      callback: (username?: string, password?: string) => void
    ) => void
  ): unknown
}

/** A bare Electron ClientRequest cancels proxy auth challenges it has no listener for. */
export function answerProxyLoginOnce(request: ProxyLoginRequest, proxySession: ProxySession): void {
  let challenged = false
  request.on('login', (authInfo, callback) => {
    // A repeat challenge means the proxy rejected the credentials; cancel rather than loop.
    const credentials = challenged
      ? null
      : getElectronProxyCredentialsForChallenge(proxySession, authInfo)
    challenged = true
    if (credentials) {
      callback(credentials.username, credentials.password)
    } else {
      callback()
    }
  })
}
