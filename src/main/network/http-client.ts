import type { Session } from 'electron'
import {
  buildConfiguredProxyEnv,
  normalizeProxyUrl,
  type NetworkProxySettings
} from '../../shared/network/network-proxy'
import { fetchWithNodeEnvProxy } from './node-env-proxy-fetch'

/** Desktop uses Chromium session/proxy state and user agent; headless hosts use Node/environment defaults.
 * Callers must consume or cancel response bodies: unread undici bodies can crash the process. */

export type MainHttpClient = {
  fetch(url: string, init?: RequestInit): Promise<Response>
  /** Desktop only: route one request through `proxy` instead of the app-wide proxy policy. */
  fetchThroughProxy?(
    proxy: NetworkProxySettings,
    url: string,
    init?: RequestInit
  ): Promise<Response>
  /** Desktop only: fetch using an isolated partition with Orca's proxy + proxy-login policy applied. */
  fetchFromPartition?(
    partition: string,
    url: string,
    init?: RequestInit,
    proxy?: NetworkProxySettings
  ): Promise<Response>
  proxySession(): Session | null
  partitionSession?(partition: string): Session
}

// fetchWithNodeEnvProxy tunnels only http(s) proxies and fetches direct otherwise; refuse instead of leaking.
function fetchThroughNodeEnvProxy(
  proxy: NetworkProxySettings,
  url: string,
  init?: RequestInit
): Promise<Response> {
  const proxyUrl = normalizeProxyUrl(proxy.httpProxyUrl)
  const protocol = proxyUrl.ok && proxyUrl.value ? new URL(proxyUrl.value).protocol : ''
  if (protocol !== 'http:' && protocol !== 'https:') {
    return Promise.reject(new Error('Proxy settings are invalid'))
  }
  return fetchWithNodeEnvProxy(url, init, buildConfiguredProxyEnv(proxy))
}

const nodeHttpClient: MainHttpClient = {
  fetch: (url, init) => fetchWithNodeEnvProxy(url, init),
  fetchThroughProxy: fetchThroughNodeEnvProxy,
  proxySession: () => null
}

let current: MainHttpClient = nodeHttpClient

export function setMainHttpClient(client: MainHttpClient | null): void {
  current = client ?? nodeHttpClient
}

export function getMainHttpClient(): MainHttpClient {
  return current
}

export function requirePartitionSession(partition: string, providerLabel: string): Session {
  const client = getMainHttpClient()
  if (!client.partitionSession) {
    throw new Error(
      `${providerLabel} usage from a session cookie needs the Orca desktop app and is not available on this server`
    )
  }
  return client.partitionSession(partition)
}
