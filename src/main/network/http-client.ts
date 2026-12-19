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
    init?: MainHttpFetchInit,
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
  return fetchWithNode(url, init, buildConfiguredProxyEnv(proxy))
}

function fetchWithNode(
  url: string,
  init?: MainHttpFetchInit,
  env = process.env
): Promise<Response> {
  const { beforeSend, ...requestInit } = init ?? {}
  return fetchWithNodeEnvProxy(url, requestInit, env, beforeSend)
}

const nodeHttpClient: MainHttpClient = {
  fetch: fetchWithNode,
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
