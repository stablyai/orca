import type { Session } from 'electron'
import { requirePartitionSession } from '../../../network/http-client'
import {
  getProxyBypassRulesFromEnvironment,
  getProxyUrlFromEnvironment,
  normalizeProxyBypassRules,
  normalizeProxyUrl,
  type NetworkProxySettings
} from '../../../../shared/network/network-proxy'
import { noProxyRulesForChromium } from '../../../../shared/network/proxy-bypass-rules'
import {
  applyProxyCaTrustToSession,
  clearProxyCaTrustFromSession
} from '../../../network/proxy-ca-trust'

export const OPENCODE_BASE_URL = 'https://opencode.ai'

const OPENCODE_SESSION_PARTITION = 'orca-opencode-go-rate-limit-fetch'
const appliedProxyKeys = new WeakMap<Session, string>()

export async function clearOpenCodeSessionCookies(openCodeSession: Session): Promise<void> {
  await openCodeSession.clearStorageData({ origin: OPENCODE_BASE_URL, storages: ['cookies'] })
}

// Why: env keys must stay CA-free so the early return in the env path can match them.
function openCodeProxyKey(
  source: 'settings' | 'env',
  proxyRules: string,
  proxyBypassRules: string,
  caKey: string | null
): string {
  const base = `${source}\0${proxyRules}\0${proxyBypassRules}`
  return caKey ? `${base}\0${caKey}` : base
}

async function setOpenCodeSessionProxy(
  openCodeSession: Session,
  proxyRules: string,
  proxyBypassRules: string,
  source: 'settings' | 'env',
  networkProxySettings?: NetworkProxySettings
): Promise<void> {
  const caResult = await applyProxyCaTrustToSession(openCodeSession, networkProxySettings, {
    proxyActive: source === 'settings',
    expectedProxy: proxyRules
  })
  if (caResult.superseded) {
    return
  }
  const key = openCodeProxyKey(source, proxyRules, proxyBypassRules, caResult.appliedCaKey)
  if (appliedProxyKeys.get(openCodeSession) === key) {
    return
  }
  await openCodeSession.setProxy({
    mode: 'fixed_servers',
    proxyRules,
    ...(proxyBypassRules ? { proxyBypassRules } : {})
  })
  await openCodeSession.closeAllConnections()
  appliedProxyKeys.set(openCodeSession, key)
}

async function ensureEnvironmentProxyForOpenCodeSession(openCodeSession: Session): Promise<void> {
  const envProxy = getProxyUrlFromEnvironment(process.env)
  const proxyBypassRules = noProxyRulesForChromium(getProxyBypassRulesFromEnvironment(process.env))
  const envKey =
    envProxy.ok && envProxy.value
      ? openCodeProxyKey('env', envProxy.value, proxyBypassRules, null)
      : null
  if (envKey && appliedProxyKeys.get(openCodeSession) === envKey) {
    return
  }
  if (appliedProxyKeys.has(openCodeSession)) {
    clearProxyCaTrustFromSession(openCodeSession)
    await openCodeSession.setProxy({ mode: 'system' })
    await openCodeSession.closeAllConnections()
    appliedProxyKeys.delete(openCodeSession)
  }
  // Environment proxy bridging is best-effort, matching the app-wide startup path.
  try {
    if ((await openCodeSession.resolveProxy(OPENCODE_BASE_URL)) !== 'DIRECT') {
      return
    }
    if (!envProxy.ok || !envProxy.value) {
      return
    }
    await setOpenCodeSessionProxy(openCodeSession, envProxy.value, proxyBypassRules, 'env')
  } catch {
    // Direct networking remains available when optional environment bridging fails.
  }
}

async function ensureProxyForOpenCodeSession(
  openCodeSession: Session,
  networkProxySettings?: NetworkProxySettings
): Promise<void> {
  const configuredProxy = normalizeProxyUrl(networkProxySettings?.httpProxyUrl)
  if (configuredProxy.ok && configuredProxy.value) {
    await setOpenCodeSessionProxy(
      openCodeSession,
      configuredProxy.value,
      normalizeProxyBypassRules(networkProxySettings?.httpProxyBypassRules),
      'settings',
      networkProxySettings
    )
    return
  }

  await ensureEnvironmentProxyForOpenCodeSession(openCodeSession)
}

export async function createOpenCodeRequestSession(
  authCookies: { name: string; value: string }[],
  networkProxySettings?: NetworkProxySettings
): Promise<Session> {
  const openCodeSession = requirePartitionSession(OPENCODE_SESSION_PARTITION, 'OpenCode Go')
  await clearOpenCodeSessionCookies(openCodeSession)
  // The isolated cookie jar must still honor Orca, environment, and system proxies.
  await ensureProxyForOpenCodeSession(openCodeSession, networkProxySettings)
  try {
    // Sequential writes ensure cleanup cannot race an in-flight cookie write after a rejection.
    for (const { name, value } of authCookies) {
      await openCodeSession.cookies.set({
        url: OPENCODE_BASE_URL,
        name,
        value,
        secure: true,
        path: '/'
      })
    }
    return openCodeSession
  } catch (error) {
    await clearOpenCodeSessionCookies(openCodeSession).catch(() => undefined)
    throw error
  }
}
