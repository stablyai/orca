import type { Session } from 'electron'
import {
  buildConfiguredProxyEnv,
  normalizeProxyUrl,
  type NetworkProxySettings
} from '../../shared/network/network-proxy'
import { fetchWithNodeEnvProxy } from './node-env-proxy-fetch'

/** Desktop uses Chromium proxy/TLS state without ambient session cookies (use fetchFromPartition for isolated cookie jars); headless hosts use Node/environment defaults.
 * Callers must consume or cancel response bodies: unread undici bodies can crash the process. */

export type MainHttpFetchInit = RequestInit & {
  /** Checked synchronously right before network dispatch (after any async proxy-readiness wait). */
  beforeSend?: () => void
}

export type MainHttpProxyFetchOptions = {
  /** Syntax of `proxy.httpProxyBypassRules`; `'no-proxy'` expands bare hosts to cover subdomains in Chromium. */
  bypassRuleStyle?: 'chromium' | 'no-proxy'
}

export type MainHttpClient = {
  fetch(url: string, init?: MainHttpFetchInit): Promise<Response>
  /** True when `fetch()` applies app-configured `networkProxySettings` (desktop Chromium session). */
  appliesConfiguredProxy?: boolean
  /** Route one request through `proxy` instead of the app-wide/environment proxy policy. */
  fetchThroughProxy?(
    proxy: NetworkProxySettings,
    url: string,
    init?: MainHttpFetchInit,
    options?: MainHttpProxyFetchOptions
  ): Promise<Response>
  /** Route one request directly, bypassing the app-wide/environment proxy policy. */
  fetchDirect?(url: string, init?: MainHttpFetchInit): Promise<Response>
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

async function fetchThroughNodeProxy(
  proxy: NetworkProxySettings,
  url: string,
  init?: MainHttpFetchInit
): Promise<Response> {
  const normalized = normalizeProxyUrl(proxy.httpProxyUrl)
  if (!normalized.ok || !normalized.value) {
    throw new Error('Proxy settings are invalid')
  }
  const proxyUrl = new URL(normalized.value)
  // Fail closed: node env proxy fetch only tunnels HTTP/HTTPS proxies; never fall back to direct fetch for SOCKS etc.
  if (proxyUrl.protocol !== 'http:' && proxyUrl.protocol !== 'https:') {
    throw new Error(`Unsupported proxy protocol for headless fetch: ${proxyUrl.protocol}`)
  }
  const port = proxyUrl.port ? Number(proxyUrl.port) : proxyUrl.protocol === 'https:' ? 443 : 80
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Proxy settings are invalid')
  }
  if (init?.beforeSend) {
    const { beforeSend, ...requestInit } = init
    return fetchWithNodeEnvProxy(url, requestInit, buildConfiguredProxyEnv(proxy), beforeSend)
  }
  return fetchWithNodeEnvProxy(url, init, buildConfiguredProxyEnv(proxy))
}

const nodeHttpClient: MainHttpClient = {
  fetch: (url, init) => {
    if (init?.beforeSend) {
      const { beforeSend, ...requestInit } = init
      return fetchWithNodeEnvProxy(url, requestInit, process.env, beforeSend)
    }
    return fetchWithNodeEnvProxy(url, init)
  },
  appliesConfiguredProxy: false,
  fetchThroughProxy: fetchThroughNodeProxy,
  fetchDirect: (url, init) => {
    if (init?.beforeSend) {
      const { beforeSend, ...requestInit } = init
      return fetchWithNodeEnvProxy(url, requestInit, {}, beforeSend)
    }
    return fetchWithNodeEnvProxy(url, init, {})
  },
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
