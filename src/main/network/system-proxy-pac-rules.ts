import { normalizeProxyBypassRules, normalizeProxyUrl } from '../../shared/network/network-proxy'
import {
  matchesProxyBypassRules,
  type ProxyBypassTarget
} from '../../shared/network/proxy-bypass-rules'

export const MAX_PARSED_SYSTEM_PROXIES = 3
const DEFAULT_PORTS: Readonly<Record<string, number>> = { 'http:': 80, 'https:': 443 }
const PAC_SCHEME_TO_PROTOCOL: Readonly<Record<string, 'http:' | 'https:' | 'socks5:'>> = {
  PROXY: 'http:',
  HTTP: 'http:',
  HTTPS: 'https:',
  SOCKS5: 'socks5:'
}
const FORBIDDEN_PAC_AUTHORITY_CHARS = /[@/?#\\]/
const RULE_SCHEME_PREFIX = /^([a-z][a-z0-9+.-]*):\/\//i
const PROXY_AUTH_PHRASE_PATTERN = /proxy authentication required/i
const PROXY_AUTH_CODE_PATTERN = /\b407\b/
const PROXY_WORD_PATTERN = /\bproxy\b/i
const PROXY_CONNECT_PATTERN = /\bproxyconnect\b/i
const SOCKS_CONNECT_PATTERN = /\bsocks connect\b/i
const SOCKS_NON_TRANSPORT_REFUSAL_PATTERN = /authentication|not allowed by ruleset/i

export type ParsedSystemProxyRules = {
  /** Ordered Go-supported proxy URLs appearing before any DIRECT directive. */
  proxies: string[]
  /** True when a DIRECT directive appeared after at least one proxy directive. */
  hasDirectFallback: boolean
  /** True when DIRECT was the first directive (direct wins over any fallback proxy). */
  directFirst: boolean
  /** True when an unsupported proxy directive (e.g. SOCKS/SOCKS4/QUIC) appeared before DIRECT. */
  hasUnsupportedProxy: boolean
}

function parsePacProxyDirective(directive: string, authority: string): string | null {
  const protocol = PAC_SCHEME_TO_PROTOCOL[directive]
  if (!protocol || !authority || FORBIDDEN_PAC_AUTHORITY_CHARS.test(authority)) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(`${protocol}//${authority}`)
  } catch {
    return null
  }
  if (
    parsed.protocol !== protocol ||
    parsed.username ||
    parsed.password ||
    (parsed.pathname !== '' && parsed.pathname !== '/') ||
    parsed.search ||
    parsed.hash ||
    !parsed.hostname ||
    parsed.port === '0'
  ) {
    return null
  }
  if (protocol === 'socks5:' && !parsed.port) {
    // Go's socks5 dialer requires an explicit port; default to IANA 1080.
    parsed.port = '1080'
  }
  const normalized = normalizeProxyUrl(parsed.toString())
  return normalized.ok && normalized.value ? normalized.value : null
}

/** Parse Chromium's PAC string into ordered Go-supported proxies and direct-fallback flags. */
export function parseSystemProxyRule(pacResult: string): ParsedSystemProxyRules {
  const proxies: string[] = []
  let hasUnsupportedProxy = false
  let sawAnyProxy = false

  for (const rawEntry of pacResult.split(';')) {
    const entry = rawEntry.trim()
    if (!entry) {
      continue
    }
    const parts = entry.split(/\s+/)
    const directive = parts[0]?.toUpperCase()
    if (directive === 'DIRECT') {
      if (parts.length !== 1) {
        continue
      }
      return sawAnyProxy
        ? { proxies, hasDirectFallback: true, directFirst: false, hasUnsupportedProxy }
        : { proxies: [], hasDirectFallback: false, directFirst: true, hasUnsupportedProxy: false }
    }
    if (!directive || parts.length !== 2) {
      continue
    }
    if (!(directive in PAC_SCHEME_TO_PROTOCOL)) {
      sawAnyProxy = true
      hasUnsupportedProxy = true
      continue
    }
    if (proxies.length >= MAX_PARSED_SYSTEM_PROXIES) {
      sawAnyProxy = true
      continue
    }
    const proxyUrl = parsePacProxyDirective(directive, parts[1]!)
    if (!proxyUrl) {
      continue
    }
    sawAnyProxy = true
    if (!proxies.includes(proxyUrl)) {
      proxies.push(proxyUrl)
    }
  }

  return { proxies, hasDirectFallback: false, directFirst: false, hasUnsupportedProxy }
}

export type SchemeAwareProxyBypassTarget = ProxyBypassTarget & { scheme: string }

export function parseProxyBypassTarget(rawUrl: string): SchemeAwareProxyBypassTarget | null {
  try {
    const parsed = new URL(rawUrl)
    const port = parsed.port ? Number(parsed.port) : DEFAULT_PORTS[parsed.protocol]
    return parsed.hostname && port
      ? { host: parsed.hostname, port, scheme: parsed.protocol.slice(0, -1).toLowerCase() }
      : null
  } catch {
    return null
  }
}

export function filterRulesForScheme(rules: readonly string[], scheme: string): string {
  return rules
    .filter((rule) => {
      const match = RULE_SCHEME_PREFIX.exec(rule)
      return !match || match[1]!.toLowerCase() === scheme
    })
    .join(';')
}

/** Exclude target URLs already bypassed by inherited Go NO_PROXY rules. */
export function excludeTargetsBypassedByNoProxy(
  inheritedRules: readonly string[],
  targetUrls: readonly string[]
): { allBypassed: boolean; targetUrls: string[] } {
  if (inheritedRules.length === 0 || targetUrls.length === 0) {
    return { allBypassed: false, targetUrls: [...targetUrls] }
  }
  const joined = inheritedRules.join(';')
  const remaining: string[] = []
  let parseableCount = 0
  let bypassedCount = 0
  for (const rawUrl of targetUrls) {
    const target = parseProxyBypassTarget(rawUrl)
    if (!target) {
      remaining.push(rawUrl)
      continue
    }
    parseableCount += 1
    if (matchesProxyBypassRules(target, joined, 'no-proxy')) {
      bypassedCount += 1
    } else {
      remaining.push(rawUrl)
    }
  }
  return {
    allBypassed: parseableCount > 0 && bypassedCount === parseableCount,
    targetUrls: remaining
  }
}

/** Evaluate Chromium-syntax Settings bypass rules against targets so Go's NO_PROXY never widens exact host rules. */
export function buildSettingsGoBypassRules(
  rawBypassRules: string | null | undefined,
  targetUrls: readonly string[]
): { allBypassed: boolean; rules: string[] } {
  const normalized = normalizeProxyBypassRules(rawBypassRules)
  if (!normalized) {
    return { allBypassed: false, rules: [] }
  }
  const ruleEntries = normalized.split(';').filter(Boolean)
  const targets = targetUrls
    .map(parseProxyBypassTarget)
    .filter((target): target is SchemeAwareProxyBypassTarget => target !== null)
  if (targets.length === 0) {
    return { allBypassed: false, rules: ruleEntries }
  }
  const bypassedHosts: string[] = []
  const proxiedTargets: SchemeAwareProxyBypassTarget[] = []
  for (const target of targets) {
    const applicable = filterRulesForScheme(ruleEntries, target.scheme)
    if (matchesProxyBypassRules(target, applicable, 'chromium')) {
      bypassedHosts.push(target.host)
    } else {
      proxiedTargets.push(target)
    }
  }
  if (proxiedTargets.length === 0) {
    return { allBypassed: true, rules: [] }
  }
  // Drop any Chromium rule that would falsely bypass a proxied target under Go's suffix-matching NO_PROXY.
  const safeRules = ruleEntries.filter(
    (rule) => !proxiedTargets.some((target) => matchesProxyBypassRules(target, rule, 'no-proxy'))
  )
  return { allBypassed: false, rules: [...safeRules, ...bypassedHosts] }
}

/** True when output reports an HTTP 407 proxy authentication challenge. */
export function isProxyAuthenticationError(output: string): boolean {
  if (PROXY_AUTH_PHRASE_PATTERN.test(output)) {
    return true
  }
  for (const line of output.split('\n')) {
    if (PROXY_AUTH_CODE_PATTERN.test(line) && PROXY_WORD_PATTERN.test(line)) {
      return true
    }
  }
  return false
}

/** True when a Go CLI failed to connect to a proxy (excluding reachable 407/SOCKS auth or policy refusals). */
export function shouldRetrySystemProxyConnectionFailure(output: string): boolean {
  if (isProxyAuthenticationError(output)) {
    return false
  }
  if (PROXY_CONNECT_PATTERN.test(output)) {
    return true
  }
  for (const line of output.split('\n')) {
    if (SOCKS_CONNECT_PATTERN.test(line) && !SOCKS_NON_TRANSPORT_REFUSAL_PATTERN.test(line)) {
      return true
    }
  }
  return false
}
