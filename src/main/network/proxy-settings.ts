import type { NetworkProxySettings } from '../../shared/network/network-proxy'
import { clearElectronProxyCredentialsForSession } from './electron-proxy-credentials'
import { runBoundedProxyApplication } from './bounded-proxy-application'
import { notifyProxySessionReadinessChanged } from './proxy-session-readiness-listeners'
import {
  defaultProxySession,
  type ProxySession,
  type ProxyLookupSession
} from './electron-default-proxy-session'
import { resolveProxyPolicyWithoutSession, type ProxyApplyResult } from './proxy-policy-resolution'
import {
  applySessionProxyResult,
  assertProxySessionNotRetired,
  proxyMemoKey,
  releaseSessionProxyPin,
  resolveAndApplySessionProxy,
  type ProxyApplyOptions,
  type SessionProxyApplicationState
} from './proxy-session-apply'

type ElectronProxyOptions = ProxyApplyOptions & { proxySession?: ProxySession }

const sessionProxyApplications = new WeakMap<ProxyLookupSession, SessionProxyApplicationState>()

export function clearProxySessionCredentials(proxySession: ProxySession): void {
  const state = sessionProxyApplications.get(proxySession)
  if (state) {
    state.credentials = null
  }
  clearElectronProxyCredentialsForSession(proxySession)
}

/** Wait for the newest policy; apply errors keep requests fail-closed. */
export async function awaitProxySessionApplication(
  proxySession: ProxyLookupSession
): Promise<boolean> {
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
  proxySession: ProxyLookupSession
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
  return (
    state !== undefined &&
    !state.retired &&
    state.readiness === 'ready' &&
    state.settledSource === 'none'
  )
}

/** True when proxySession is pinned to an app/env fixed_servers override rather than OS system policy. */
export function isProxySessionPinnedOverride(proxySession: ProxyLookupSession): boolean {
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

export function isProxySessionRetired(proxySession: ProxySession): boolean {
  return sessionProxyApplications.get(proxySession)?.retired === true
}

export async function retireProxySessionApplication(proxySession: ProxySession): Promise<void> {
  const state = getSessionProxyApplicationState(proxySession)
  state.retired = true
  state.settledSource = null
  clearProxySessionCredentials(proxySession)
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
  if (!allowRetired) {
    assertProxySessionNotRetired(state)
  }
  const operation = state.tail
    .catch(() => {})
    .then(() => {
      if (!allowRetired) {
        assertProxySessionNotRetired(state)
      }
      return runBoundedProxyApplication(() => apply(state))
    })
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

export async function ensureElectronProxyFromEnvironment(
  options: ElectronProxyOptions & { force?: boolean } = {}
): Promise<ProxyApplyResult> {
  const proxySession = options.proxySession ?? defaultProxySession()
  if (!proxySession) {
    return resolveProxyPolicyWithoutSession({}, options.env ?? process.env)
  }
  return enqueueSessionProxyApplication(proxySession, (state) => {
    if (!options.force && state.appliedResult !== null) {
      if (state.settledKey === proxyMemoKey(state.appliedResult)) {
        return Promise.resolve(state.appliedResult)
      }
      return applySessionProxyResult(proxySession, state, state.appliedResult, state.credentials)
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
  return applyProxySettingsToSession(proxySession, settings, {
    env: options.env,
    probeUrl: options.probeUrl
  })
}
