import { normalizeProxyBypassRules, normalizeProxyUrl } from '../../shared/network/network-proxy'
import {
  matchesProxyBypassRules,
  type ProxyBypassTarget
} from '../../shared/network/proxy-bypass-rules'

const MAX_PARSED_SYSTEM_PROXIES = 3
const DEFAULT_PORTS: Readonly<Record<string, number>> = { 'http:': 80, 'https:': 443 }
const PAC_SCHEME_TO_PROTOCOL: Readonly<Record<string, 'http:' | 'https:' | 'socks5:'>> = {
  PROXY: 'http:',
  HTTP: 'http:',
  HTTPS: 'https:',
  SOCKS5: 'socks5:'
}
const FORBIDDEN_PAC_AUTHORITY_CHARS = /[@/?#\\]/
const PROXY_AUTH_REQUIRED_PATTERN =
  /proxy authentication required|\b407\b.*\bproxy\b|\bproxy\b.*\b407\b/i
const PROXY_CONNECTION_FAILURE_PATTERN = /\bproxyconnect\b|\bsocks connect\b/i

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
    const proxyUrl = parsePacProxyDirective(directive, parts[1]!)
    if (!proxyUrl) {
      continue
    }
    sawAnyProxy = true
    if (proxies.length < MAX_PARSED_SYSTEM_PROXIES && !proxies.includes(proxyUrl)) {
      proxies.push(proxyUrl)
    }
  }

  return { proxies, hasDirectFallback: false, directFirst: false, hasUnsupportedProxy }
}

export function parseProxyBypassTarget(rawUrl: string): ProxyBypassTarget | null {
  try {
    const parsed = new URL(rawUrl)
    const port = parsed.port ? Number(parsed.port) : DEFAULT_PORTS[parsed.protocol]
    return parsed.hostname && port ? { host: parsed.hostname, port } : null
  } catch {
    return null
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
  const targets = targetUrls
    .map(parseProxyBypassTarget)
    .filter((target): target is ProxyBypassTarget => target !== null)
  if (targets.length === 0) {
    return { allBypassed: false, rules: normalized.split(';').filter(Boolean) }
  }
  const bypassedHosts: string[] = []
  const proxiedTargets: ProxyBypassTarget[] = []
  for (const target of targets) {
    if (matchesProxyBypassRules(target, normalized, 'chromium')) {
      bypassedHosts.push(target.host)
    } else {
      proxiedTargets.push(target)
    }
  }
  if (proxiedTargets.length === 0) {
    return { allBypassed: true, rules: [] }
  }
  // Drop any Chromium rule that would falsely bypass a proxied target under Go's suffix-matching NO_PROXY.
  const safeRules = normalized
    .split(';')
    .filter(
      (rule) =>
        Boolean(rule) &&
        !proxiedTargets.some((target) => matchesProxyBypassRules(target, rule, 'no-proxy'))
    )
  return { allBypassed: false, rules: [...safeRules, ...bypassedHosts] }
}

/** True when output reports an HTTP 407 proxy authentication challenge. */
export function isProxyAuthenticationError(output: string): boolean {
  return PROXY_AUTH_REQUIRED_PATTERN.test(output)
}

/** True when a Go CLI failed to connect to a proxy (excluding reachable 407 auth challenges). */
export function shouldRetrySystemProxyConnectionFailure(output: string): boolean {
  return PROXY_CONNECTION_FAILURE_PATTERN.test(output) && !isProxyAuthenticationError(output)
}
