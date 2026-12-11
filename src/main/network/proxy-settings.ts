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
import { runBoundedProxyApplication } from './bounded-proxy-application'
import { notifyProxySessionReadinessChanged } from './proxy-session-readiness-listeners'
import { defaultProxySession, type ProxySession } from './electron-default-proxy-session'
import {
  buildProxyApplyTarget,
  PROXY_PROBE_URL,
  proxyMemoKey,
  resolveProxyPolicyWithoutSession,
  type ProxyApplyResult
} from './proxy-policy-resolution'
import { clearProxyCaTrustFromSession, syncSessionProxyCaTrust } from './proxy-ca-trust'

type SessionProxyApplicationState = {
  appliedKey: string | null
  settledKey: string | null
  appliedCaKey: string | null
  // syncSessionProxyCaTrust also keeps an optional caCleanupPending flag on this state.
  appliedResult: Extract<ProxyApplyResult, { source: 'settings' | 'env' }> | null
  settledSource: ProxyApplyResult['source'] | null
  credentials: ElectronProxyCredentials | null
  tail: Promise<unknown>
  readiness: 'ready' | 'pending' | 'failed'
  retired: boolean
}
type ProxyApplyOptions = {
  env?: Record<string, string | undefined>
  probeUrl?: string
}

type ElectronProxyOptions = ProxyApplyOptions & {
  proxySession?: ProxySession
}

let sessionProxyApplications = new WeakMap<ProxySession, SessionProxyApplicationState>()

export function clearProxySessionCredentials(proxySession: ProxySession): void {
  const state = sessionProxyApplications.get(proxySession)
  if (state) {
    state.credentials = null
  }
  clearElectronProxyCredentialsForSession(proxySession)
}

/** Wait for the newest policy; apply errors keep requests fail-closed. */
export async function awaitProxySessionApplication(proxySession: ProxySession): Promise<boolean> {
  while (true) {
    const state = sessionProxyApplications.get(proxySession)
    if (!state || state.retired) {
      return !state
    }
    const observed = state.tail
    try {
      await observed
    } catch {
      if (state.tail === observed) {
        return false
      }
      continue
    }
    if (state.tail === observed) {
      return !state.retired
    }
  }
}

/** Readiness without waiting: true only once the newest policy applied (or none is tracked). */
export function isProxySessionApplicationReady(proxySession: ProxySession): boolean {
  const state = sessionProxyApplications.get(proxySession)
  return !state || (!state.retired && state.readiness === 'ready')
}

export function getProxySessionApplicationReadiness(
  proxySession: ProxySession
): boolean | Promise<boolean> {
  const state = sessionProxyApplications.get(proxySession)
  if (!state || (!state.retired && state.readiness === 'ready')) {
    return true
  }
  if (state.retired || state.readiness === 'failed') {
    return false
  }
  return awaitProxySessionApplication(proxySession)
}

/** True once settled in system mode with no app/env proxy and baseline probe DIRECT; callers must still probe target origins for selective OS PAC/bypass rules. */
export function isProxySessionDirect(proxySession: ProxySession): boolean {
  const state = sessionProxyApplications.get(proxySession)
  return Boolean(
    state && !state.retired && state.readiness === 'ready' && state.settledSource === 'none'
  )
}

/** True when proxySession is pinned to an app/env fixed_servers override rather than OS system policy. */
export function isProxySessionPinnedOverride(proxySession: ProxySession): boolean {
  const state = sessionProxyApplications.get(proxySession)
  return state !== undefined && !state.retired && state.appliedKey !== null
}

export const proxySessionPolicyGeneration = (proxySession: ProxySession): unknown =>
  sessionProxyApplications.get(proxySession)?.tail

export async function releaseProxySessionApplication(
  proxySession: ProxySession,
  allowRetired = false
): Promise<void> {
  await enqueueSessionProxyApplication(
    proxySession,
    async (state) => {
      await releaseSessionProxyPin(proxySession, state)
      clearElectronProxyCredentialsForSession(proxySession)
      return null
    },
    allowRetired
  )
}

export async function retireProxySessionApplication(proxySession: ProxySession): Promise<void> {
  const state = getSessionProxyApplicationState(proxySession)
  state.retired = true
  state.settledSource = null
  notifyProxySessionReadinessChanged(proxySession)
  try {
    await releaseProxySessionApplication(proxySession, true)
  } finally {
    clearProxySessionCredentials(proxySession)
  }
}

function getSessionProxyApplicationState(proxySession: ProxySession): SessionProxyApplicationState {
  let state = sessionProxyApplications.get(proxySession)
  if (!state) {
    state = {
      appliedKey: null,
      settledKey: null,
      appliedCaKey: null,
      appliedResult: null,
      settledSource: null,
      credentials: null,
      tail: Promise.resolve(),
      readiness: 'ready',
      retired: false
    }
    sessionProxyApplications.set(proxySession, state)
  }
  return state
}

async function enqueueSessionProxyApplication<T extends ProxyApplyResult | null>(
  proxySession: ProxySession,
  apply: (state: SessionProxyApplicationState) => Promise<T>,
  allowRetired = false
): Promise<T> {
  const state = getSessionProxyApplicationState(proxySession)
  if (state.retired && !allowRetired) {
    throw new Error('Proxy session is retired')
  }
  const operation = state.tail
    .catch(() => {})
    .then(() => runBoundedProxyApplication(() => apply(state)))
  state.tail = operation
  state.readiness = 'pending'
  state.settledSource = null
  notifyProxySessionReadinessChanged(proxySession)
  void operation.then(
    (result) => {
      if (state.tail === operation) {
        state.readiness = 'ready'
        state.settledSource = result?.source ?? null
        notifyProxySessionReadinessChanged(proxySession)
      }
    },
    () => {
      if (state.tail === operation) {
        state.readiness = 'failed'
        state.settledSource = null
        notifyProxySessionReadinessChanged(proxySession)
      }
    }
  )
  return operation
}

export function applyProxySettingsToSession(
  proxySession: ProxySession,
  settings: NetworkProxySettings,
  options: ProxyApplyOptions = {}
): Promise<ProxyApplyResult> {
  return enqueueSessionProxyApplication(proxySession, (state) =>
    resolveAndApplySessionProxy(proxySession, state, settings, options)
  )
}

async function resolveAndApplySessionProxy(
  proxySession: ProxySession,
  state: SessionProxyApplicationState,
  settings: NetworkProxySettings,
  options: ProxyApplyOptions
): Promise<ProxyApplyResult> {
  const env = options.env ?? process.env
  const configured = normalizeProxyUrl(settings.httpProxyUrl)
  if (configured.ok && configured.value) {
    const { result, credentials } = buildProxyApplyTarget(
      'settings',
      configured.value,
      settings.httpProxyBypassRules
    )
    return applySessionProxyResult(proxySession, state, result, credentials, settings)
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
    await syncSessionProxyCaTrust(proxySession, state, 'none', { closeOnChange: true })
    return envTarget.result
  }

  // Release our pin before probing or it would answer instead of system policy.
  await releaseSessionProxyPin(proxySession, state)
  if ((await proxySession.resolveProxy(options.probeUrl ?? PROXY_PROBE_URL)) !== 'DIRECT') {
    return { source: 'system' }
  }
  if (!envProxy.ok) {
    return { source: configured.ok ? 'invalid-env' : 'invalid-settings' }
  }
  return envTarget
    ? applySessionProxyResult(proxySession, state, envTarget.result, envTarget.credentials)
    : { source: configured.ok ? 'none' : 'invalid-settings' }
}

async function releaseSessionProxyPin(
  proxySession: ProxySession,
  state: SessionProxyApplicationState
): Promise<void> {
  if (state.appliedKey === null) {
    await syncSessionProxyCaTrust(proxySession, state, 'none', { closeOnChange: true })
    return
  }
  await proxySession.setProxy({ mode: 'system' })
  // Retain the pin marker until stale pooled connections close so retries cannot skip cleanup.
  state.settledKey = null
  state.credentials = null
  setElectronProxyCredentialsForSession(proxySession, null)
  clearProxyCaTrustFromSession(proxySession)
  state.appliedCaKey = null
  await proxySession.closeAllConnections?.()
  state.appliedKey = null
  state.appliedResult = null
}

async function applySessionProxyResult(
  proxySession: ProxySession,
  state: SessionProxyApplicationState,
  result: Extract<ProxyApplyResult, { source: 'settings' | 'env' }>,
  credentials: ElectronProxyCredentials | null,
  settings?: NetworkProxySettings
): Promise<ProxyApplyResult> {
  const key = proxyMemoKey(result)
  const proxyChanged =
    state.settledKey !== key || !haveSameElectronProxyCredentials(state.credentials, credentials)
  if (proxyChanged) {
    await proxySession.setProxy({
      mode: 'fixed_servers',
      proxyRules: result.proxyRules,
      ...(result.proxyBypassRules ? { proxyBypassRules: result.proxyBypassRules } : {})
    })
    state.appliedKey = key
    state.settledKey = null
    state.appliedResult = result
    state.credentials = credentials
    setElectronProxyCredentialsForSession(proxySession, credentials)
  }
  const caChanged = await syncSessionProxyCaTrust(proxySession, state, result.source, {
    expectedProxy: result.proxyRules,
    settings,
    closeOnChange: true
  })
  if (proxyChanged && !caChanged) {
    await proxySession.closeAllConnections?.()
  }
  state.settledKey = key
  return result
}

export async function ensureElectronProxyFromEnvironment(
  options: ElectronProxyOptions & { force?: boolean } = {}
): Promise<ProxyApplyResult> {
  const proxySession = options.proxySession ?? defaultProxySession()
  if (!proxySession) {
    return resolveProxyPolicyWithoutSession({}, options.env ?? process.env)
  }
  return enqueueSessionProxyApplication(proxySession, (state) => {
    if (!options.force && state.appliedResult !== null) {
      return state.settledKey === proxyMemoKey(state.appliedResult)
        ? Promise.resolve(state.appliedResult)
        : applySessionProxyResult(proxySession, state, state.appliedResult, state.credentials)
    }
    return resolveAndApplySessionProxy(proxySession, state, {}, options)
  })
}

export function applyElectronProxySettings(
  settings: NetworkProxySettings,
  options: ElectronProxyOptions = {}
): Promise<ProxyApplyResult> {
  const proxySession = options.proxySession ?? defaultProxySession()
  if (!proxySession) {
    return Promise.resolve(resolveProxyPolicyWithoutSession(settings, options.env ?? process.env))
  }
  return applyProxySettingsToSession(proxySession, settings, options)
}
