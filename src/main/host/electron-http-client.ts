import { createHash } from 'node:crypto'
import { session, type Session } from 'electron'
import type {
  MainHttpClient,
  MainHttpFetchInit,
  MainHttpProxyFetchOptions
} from '../network/http-client'
import { hasElectronProxyCredentialsForSession } from '../network/electron-proxy-credentials'
import {
  applyProxySettingsToSession,
  getProxySessionApplicationReadiness
} from '../network/proxy-settings'
import type { NetworkProxySettings } from '../../shared/network/network-proxy'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { fetchWithElectronClientRequest } from './electron-client-request-fetch'

function isHttpUrl(url: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol)
  } catch {
    return false
  }
}

async function hasConfiguredProxyCredentials(
  proxySession: Session,
  signal: AbortSignal | undefined
): Promise<boolean> {
  // Credentials are installed while a proxy policy applies; a cold request must wait for it.
  const readiness = getProxySessionApplicationReadiness(proxySession)
  if (readiness !== true && !(await waitForPromiseWithSignal(Promise.resolve(readiness), signal))) {
    return false
  }
  return hasElectronProxyCredentialsForSession(proxySession)
}

async function fetchFromSession(
  proxySession: Session,
  url: string,
  init: MainHttpFetchInit | undefined
): Promise<Response> {
  const { beforeSend, ...requestInit } = init ?? {}
  // Electron's session.fetch rejects redirect:'manual'; ClientRequest exposes manual hops and answers proxy login.
  const useClientRequest =
    isHttpUrl(url) &&
    (requestInit.redirect === 'manual' ||
      (await hasConfiguredProxyCredentials(proxySession, requestInit.signal ?? undefined)))
  beforeSend?.()
  if (useClientRequest) {
    return fetchWithElectronClientRequest(
      new Request(url, requestInit),
      proxySession,
      requestInit.credentials
    )
  }
  return proxySession.fetch(url, requestInit)
}

async function fetchFromDefaultSession(url: string, init?: MainHttpFetchInit): Promise<Response> {
  // Not ready falls through (default-session guard cancels it); omit cookies so main fetch stays stateless like headless Node.
  return fetchFromSession(session.defaultSession, url, { ...init, credentials: 'omit' })
}

/** One in-memory partition per proxy so concurrent requests through different proxies never share a session. */
async function fetchThroughProxy(
  proxy: NetworkProxySettings,
  url: string,
  init?: MainHttpFetchInit,
  options?: MainHttpProxyFetchOptions
): Promise<Response> {
  const bypassRuleStyle = options?.bypassRuleStyle
  // Hash so proxy credentials never appear in the partition name, and keep Chromium vs NO_PROXY rules isolated.
  const key = createHash('sha256')
    .update(
      `${proxy.httpProxyUrl ?? ''}\0${proxy.httpProxyBypassRules ?? ''}\0${bypassRuleStyle ?? 'chromium'}`
    )
    .digest('hex')
    .slice(0, 32)
  const proxySession = session.fromPartition(`orca-proxy-${key}`)
  const applied = await applyProxySettingsToSession(proxySession, proxy, {
    probeUrl: url,
    ...(bypassRuleStyle ? { bypassRuleStyle } : {})
  })
  if (applied.source !== 'settings') {
    throw new Error('Proxy settings are invalid')
  }
  return fetchFromSession(proxySession, url, { ...init, credentials: 'omit' })
}

const directProxySetup = new WeakMap<Session, Promise<void>>()

function ensureDirectProxySession(directSession: Session): Promise<void> {
  const existing = directProxySetup.get(directSession)
  if (existing) {
    return existing
  }
  const setup = directSession.setProxy({ mode: 'direct' }).catch((error: unknown) => {
    if (directProxySetup.get(directSession) === setup) {
      directProxySetup.delete(directSession)
    }
    throw error
  })
  directProxySetup.set(directSession, setup)
  return setup
}

/** One in-memory direct partition so per-agent direct overrides bypass app-wide proxies without mutating defaultSession. */
async function fetchDirect(url: string, init?: MainHttpFetchInit): Promise<Response> {
  const signal = init?.signal ?? undefined
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  const directSession = session.fromPartition('orca-proxy-direct')
  await waitForPromiseWithSignal(ensureDirectProxySession(directSession), signal)
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  return fetchFromSession(directSession, url, { ...init, credentials: 'omit' })
}

type PartitionProxyApplyResult = Awaited<ReturnType<typeof applyProxySettingsToSession>>

const pendingPartitionProxy = new WeakMap<
  Session,
  { key: string; promise: Promise<PartitionProxyApplyResult> }
>()

function applyPartitionProxyCoalesced(
  targetSession: Session,
  proxy: NetworkProxySettings | undefined,
  probeUrl: string
): Promise<PartitionProxyApplyResult> {
  const key = `${proxy?.httpProxyUrl ?? ''}\0${proxy?.httpProxyBypassRules ?? ''}`
  const existing = pendingPartitionProxy.get(targetSession)
  if (existing?.key === key) {
    return existing.promise
  }
  const promise = applyProxySettingsToSession(targetSession, proxy ?? {}, { probeUrl })
  const entry = { key, promise }
  pendingPartitionProxy.set(targetSession, entry)
  const cleanup = (): void => {
    if (pendingPartitionProxy.get(targetSession) === entry) {
      pendingPartitionProxy.delete(targetSession)
    }
  }
  void promise.then(cleanup, cleanup)
  return promise
}

async function fetchFromPartition(
  partition: string,
  url: string,
  init?: RequestInit,
  proxy?: NetworkProxySettings
): Promise<Response> {
  const signal = init?.signal ?? undefined
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  const targetSession = session.fromPartition(partition)
  const applied = await waitForPromiseWithSignal(
    applyPartitionProxyCoalesced(targetSession, proxy, url),
    signal
  )
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  if (proxy?.httpProxyUrl?.trim() && applied.source !== 'settings') {
    throw new Error('Proxy settings are invalid')
  }
  return fetchFromSession(targetSession, url, init)
}

/** Chromium honors proxy/TLS state without ambient cookies; read defaultSession per call because it throws before app readiness. */
export const electronHttpClient: MainHttpClient = {
  fetch: fetchFromDefaultSession,
  appliesConfiguredProxy: true,
  fetchThroughProxy,
  fetchDirect,
  fetchFromPartition,
  proxySession: () => session.defaultSession,
  partitionSession: (partition) => session.fromPartition(partition)
}
