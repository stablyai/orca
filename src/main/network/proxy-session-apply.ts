import {
  getProxyBypassRulesFromEnvironment,
  getProxyUrlFromEnvironment,
  normalizeProxyUrl,
  type NetworkProxySettings
} from '../../shared/network/network-proxy'
import {
  clearElectronProxyCredentialsForSession,
  haveSameElectronProxyCredentials,
  setElectronProxyCredentialsForSession,
  type ElectronProxyCredentials
} from './electron-proxy-credentials'
import type { ProxySession } from './electron-default-proxy-session'
import {
  buildProxyApplyTarget,
  PROXY_PROBE_URL,
  type ProxyApplyResult
} from './proxy-policy-resolution'

// Only the read can time out. Native mutations must settle before the queue advances.
async function probeProxy(session: ProxySession, url: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      session.resolveProxy(url),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 3_000)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

export type ProxyApplyOptions = {
  env?: Record<string, string | undefined>
  probeUrl?: string
  bypassRuleStyle?: 'chromium' | 'no-proxy'
}

export type SessionProxyApplicationState = {
  appliedKey: string | null
  settledKey: string | null
  appliedResult: Extract<ProxyApplyResult, { source: 'settings' | 'env' }> | null
  settledSource: ProxyApplyResult['source'] | null
  credentials: ElectronProxyCredentials | null
  tail: Promise<unknown>
  readiness: 'ready' | 'pending' | 'failed'
  retired: boolean
}

export function proxyMemoKey(result: ProxyApplyResult): string {
  return result.source === 'settings' || result.source === 'env'
    ? `${result.source}\0${result.proxyRules}\0${result.proxyBypassRules ?? ''}`
    : result.source
}

export function assertProxySessionNotRetired(
  state: SessionProxyApplicationState,
  proxySession?: ProxySession
): void {
  if (state.retired) {
    if (proxySession) {
      state.credentials = null
      clearElectronProxyCredentialsForSession(proxySession)
    }
    throw new Error('Proxy session is retired')
  }
}

export async function releaseSessionProxyPin(
  proxySession: ProxySession,
  state: SessionProxyApplicationState
): Promise<void> {
  if (state.appliedKey === null) {
    return
  }
  await proxySession.setProxy({ mode: 'system' })
  // Retain the pin marker until stale pooled connections close so retries cannot skip cleanup.
  state.settledKey = null
  state.credentials = null
  setElectronProxyCredentialsForSession(proxySession, null)
  await proxySession.closeAllConnections?.()
  state.appliedKey = null
  state.appliedResult = null
}

export async function applySessionProxyResult(
  proxySession: ProxySession,
  state: SessionProxyApplicationState,
  result: Extract<ProxyApplyResult, { source: 'settings' | 'env' }>,
  credentials: ElectronProxyCredentials | null
): Promise<ProxyApplyResult> {
  const key = proxyMemoKey(result)
  if (
    state.settledKey === key &&
    haveSameElectronProxyCredentials(state.credentials, credentials)
  ) {
    return result
  }
  assertProxySessionNotRetired(state)
  await proxySession.setProxy({
    mode: 'fixed_servers',
    proxyRules: result.proxyRules,
    ...(result.proxyBypassRules ? { proxyBypassRules: result.proxyBypassRules } : {})
  })
  // Retain pin metadata so retirement still unpins Chromium, but never republish retired credentials.
  state.appliedKey = key
  state.settledKey = null
  state.appliedResult = result
  assertProxySessionNotRetired(state, proxySession)
  state.credentials = credentials
  setElectronProxyCredentialsForSession(proxySession, credentials)
  await proxySession.closeAllConnections?.()
  assertProxySessionNotRetired(state, proxySession)
  state.settledKey = key
  return result
}

export async function resolveAndApplySessionProxy(
  proxySession: ProxySession,
  state: SessionProxyApplicationState,
  settings: NetworkProxySettings,
  options: ProxyApplyOptions
): Promise<ProxyApplyResult> {
  const env = options.env ?? process.env
  const configured = normalizeProxyUrl(settings.httpProxyUrl)
  if (configured.ok && configured.value) {
    const target = buildProxyApplyTarget(
      'settings',
      configured.value,
      settings.httpProxyBypassRules,
      options.bypassRuleStyle
    )
    return applySessionProxyResult(proxySession, state, target.result, target.credentials)
  }

  const envProxy = getProxyUrlFromEnvironment(env)
  const envTarget =
    envProxy.ok && envProxy.value
      ? buildProxyApplyTarget('env', envProxy.value, getProxyBypassRulesFromEnvironment(env))
      : null
  if (
    envTarget &&
    state.settledKey === proxyMemoKey(envTarget.result) &&
    haveSameElectronProxyCredentials(state.credentials, envTarget.credentials)
  ) {
    return envTarget.result
  }

  // Release our pin before probing or it would answer instead of system policy.
  await releaseSessionProxyPin(proxySession, state)
  assertProxySessionNotRetired(state)
  const route = await probeProxy(proxySession, options.probeUrl ?? PROXY_PROBE_URL)
  // A stalled lookup leaves the session in system mode, where Chromium holds each request on it. An env proxy's precedence is unknown, so that stays closed.
  if (route === null && envTarget) {
    throw new Error('Proxy resolution timed out')
  }
  if (route !== 'DIRECT') {
    return { source: 'system' }
  }
  assertProxySessionNotRetired(state)
  if (!envProxy.ok) {
    return { source: configured.ok ? 'invalid-env' : 'invalid-settings' }
  }
  return envTarget
    ? applySessionProxyResult(proxySession, state, envTarget.result, envTarget.credentials)
    : { source: configured.ok ? 'none' : 'invalid-settings' }
}
