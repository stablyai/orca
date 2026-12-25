import type { Session } from 'electron'
import {
  buildConfiguredProxyEnv,
  normalizeProxyBypassRules,
  normalizeProxyUrl,
  type NetworkProxySettings
} from '../../shared/network/network-proxy'
import { matchesProxyBypassRules } from '../../shared/network/proxy-bypass-rules'
import { readNetworkProxySettings } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { fetchWithNodeEnvProxy } from './node-env-proxy-fetch'
import { directFetchWithOsTrust } from './node-system-ca'

/** Desktop uses Chromium proxy/TLS state without ambient session cookies (use fetchFromPartition for isolated cookie jars); headless hosts use Node/environment defaults.
 * Callers must consume or cancel response bodies: unread undici bodies can crash the process. */

export type MainHttpFetchInit = RequestInit & {
  /** Checked synchronously right before network dispatch (after any async proxy-readiness wait). */
  beforeSend?: () => void
}

export type MainHttpClient = {
  fetch(url: string, init?: MainHttpFetchInit): Promise<Response>
  /** True when `fetch()` applies app-configured `networkProxySettings` (desktop Chromium session). */
  appliesConfiguredProxy?: boolean
  /** Route one request through `proxy` instead of the app-wide/environment proxy policy. */
  fetchThroughProxy?(
    proxy: NetworkProxySettings,
    url: string,
    init?: MainHttpFetchInit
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

// Empty rules never match: link previews pass none and must not reach loopback directly.
function isBypassedByRules(proxy: NetworkProxySettings, url: string): boolean {
  const rules = normalizeProxyBypassRules(proxy.httpProxyBypassRules)
  const { hostname, port, protocol } = new URL(url)
  const target = { host: hostname, port: Number(port) || (protocol === 'https:' ? 443 : 80) }
  return rules !== '' && matchesProxyBypassRules(target, rules, 'no-proxy')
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
  const { beforeSend, ...requestInit } = init ?? {}
  // Fail closed: node env proxy fetch only tunnels HTTP/HTTPS proxies; only bypassed targets may skip SOCKS etc.
  if (proxyUrl.protocol !== 'http:' && proxyUrl.protocol !== 'https:') {
    if (isBypassedByRules(proxy, url)) {
      // A followed redirect could leave the bypassed host without the proxy.
      const redirect = requestInit.redirect === 'manual' ? 'manual' : 'error'
      return directFetchWithOsTrust(url, { ...requestInit, redirect }, beforeSend)
    }
    throw new Error(`Unsupported proxy protocol for headless fetch: ${proxyUrl.protocol}`)
  }
  const port = proxyUrl.port ? Number(proxyUrl.port) : proxyUrl.protocol === 'https:' ? 443 : 80
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Proxy settings are invalid')
  }
  return fetchWithNodeEnvProxy(url, requestInit, buildConfiguredProxyEnv(proxy), beforeSend)
}

const nodeHttpClient: MainHttpClient = {
  fetch: (url, init) => {
    const configured = readNetworkProxySettings()
    if (configured?.httpProxyUrl?.trim()) {
      return fetchThroughNodeProxy(configured, url, init)
    }
    if (init?.beforeSend) {
      const { beforeSend, ...requestInit } = init
      return fetchWithNodeEnvProxy(url, requestInit, process.env, beforeSend)
    }
    return fetchWithNodeEnvProxy(url, init)
  },
  appliesConfiguredProxy: false,
  fetchThroughProxy: fetchThroughNodeProxy,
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
