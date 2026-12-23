import {
  getProxyBypassRulesFromEnvironment,
  getProxyUrlFromEnvironment,
  normalizeNoProxyRules,
  normalizeProxyBypassRules,
  normalizeProxyUrl,
  type NetworkProxySettings
} from '../../shared/network/network-proxy'
import { noProxyRulesForChromium } from '../../shared/network/proxy-bypass-rules'
import {
  separateElectronProxyCredentials,
  type ElectronProxyCredentials
} from './electron-proxy-credentials'

export const PROXY_PROBE_URL = 'https://api.anthropic.com/'

export type ProxyApplyResult =
  | { source: 'settings'; proxyRules: string; proxyBypassRules?: string }
  | { source: 'env'; proxyRules: string; proxyBypassRules?: string }
  | { source: 'system' | 'none' | 'invalid-settings' | 'invalid-env' }

export function buildProxyApplyTarget(
  source: 'settings' | 'env',
  proxyUrl: string,
  rawBypassRules: string | null | undefined,
  bypassRuleStyle?: 'chromium' | 'no-proxy'
): {
  result: Extract<ProxyApplyResult, { source: 'settings' | 'env' }>
  credentials: ElectronProxyCredentials | null
} {
  const { proxyRules, credentials } = separateElectronProxyCredentials(proxyUrl)
  const useNoProxyStyle = source === 'env' || bypassRuleStyle === 'no-proxy'
  // Apply the 4096-char cap before expanding NO_PROXY bare hosts into host;*.host pairs.
  const rules = useNoProxyStyle
    ? normalizeNoProxyRules(rawBypassRules ?? undefined)
    : normalizeProxyBypassRules(rawBypassRules)
  const bypassRules = useNoProxyStyle ? noProxyRulesForChromium(rules) : rules
  return {
    result: { source, proxyRules, ...(bypassRules ? { proxyBypassRules: bypassRules } : {}) },
    credentials
  }
}

export function resolveProxyPolicyWithoutSession(
  settings: NetworkProxySettings,
  env: Record<string, string | undefined>
): ProxyApplyResult {
  const configured = normalizeProxyUrl(settings.httpProxyUrl)
  if (configured.ok && configured.value) {
    return buildProxyApplyTarget('settings', configured.value, settings.httpProxyBypassRules).result
  }

  const envProxy = getProxyUrlFromEnvironment(env)
  if (envProxy.ok && envProxy.value) {
    return buildProxyApplyTarget('env', envProxy.value, getProxyBypassRulesFromEnvironment(env))
      .result
  }
  if (!configured.ok) {
    return { source: 'invalid-settings' }
  }
  return { source: envProxy.ok ? 'none' : 'invalid-env' }
}
