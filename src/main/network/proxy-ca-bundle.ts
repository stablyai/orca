import { X509Certificate } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { isIP } from 'node:net'

const MAX_CA_BUNDLE_BYTES = 1024 * 1024
const MAX_CACHED_BUNDLES = 8
const MAX_PRESENTED_CHAIN_DEPTH = 10
const PEM_BEGIN = '-----BEGIN CERTIFICATE-----'
const PEM_END = '-----END CERTIFICATE-----'

// Why: a lazy regex rescans the rest of the file for every BEGIN without an END, which is
// quadratic and blocks the main process for seconds on a malformed 1 MiB bundle.
function extractPemCertificateBlocks(pem: string): string[] {
  const blocks: string[] = []
  let pos = 0
  for (;;) {
    const begin = pem.indexOf(PEM_BEGIN, pos)
    if (begin === -1) {
      break
    }
    const end = pem.indexOf(PEM_END, begin + PEM_BEGIN.length)
    if (end === -1) {
      break
    }
    pos = end + PEM_END.length
    blocks.push(pem.slice(begin, pos))
  }
  return blocks
}

export type ProxyCaCertificateNode = {
  data: string
  issuerCert?: ProxyCaCertificateNode
}

/** Flattens Electron's linked certificate structure into leaf-first PEM blocks. */
export function collectPresentedChain(certificate: ProxyCaCertificateNode): string[] {
  const chain: string[] = []
  const seen = new Set<string>()
  let node: ProxyCaCertificateNode | undefined = certificate
  while (node?.data && chain.length < MAX_PRESENTED_CHAIN_DEPTH) {
    if (seen.has(node.data)) {
      break
    }
    seen.add(node.data)
    chain.push(node.data)
    // Electron represents self-signed certificates with issuerCert pointing to itself.
    node = node.issuerCert === node ? undefined : node.issuerCert
  }
  return chain
}

export type ProxyCaBundle = {
  path: string
  cacheKey: string
  pemBlocks: readonly string[]
  anchors: readonly X509Certificate[]
}

export type ProxyCaLoadResult = {
  bundle: ProxyCaBundle | null
  error: string | null
}

type CacheEntry = {
  key: string
  bundle: ProxyCaBundle | null
  error: string | null
}

const bundleCache = new Map<string, CacheEntry>()

function storeBundleCache(caPath: string, entry: CacheEntry): void {
  bundleCache.delete(caPath)
  bundleCache.set(caPath, entry)
  if (bundleCache.size > MAX_CACHED_BUNDLES) {
    const oldest = bundleCache.keys().next().value
    if (oldest !== undefined) {
      bundleCache.delete(oldest)
    }
  }
}

/** Reads and parses a PEM CA bundle, memoized on (path, size, mtime) without logging paths or PEM content. */
export async function loadProxyCaBundle(caPath: string): Promise<ProxyCaLoadResult> {
  let key: string
  try {
    const stats = await stat(caPath)
    if (!stats.isFile()) {
      const error = 'Proxy CA bundle must be a regular file.'
      storeBundleCache(caPath, { key: `${caPath}\0not-file`, bundle: null, error })
      return { bundle: null, error }
    }
    if (stats.size <= 0) {
      const error = 'Proxy CA bundle contains no PEM certificates.'
      storeBundleCache(caPath, { key: `${caPath}\0empty`, bundle: null, error })
      return { bundle: null, error }
    }
    if (stats.size > MAX_CA_BUNDLE_BYTES) {
      const error = 'Proxy CA bundle exceeds the maximum supported size.'
      storeBundleCache(caPath, { key: `${caPath}\0too-large`, bundle: null, error })
      return { bundle: null, error }
    }
    key = `${caPath}\0${stats.size}\0${stats.mtimeMs}`
  } catch {
    const error = 'Proxy CA bundle could not be read.'
    storeBundleCache(caPath, { key: `${caPath}\0missing`, bundle: null, error })
    return { bundle: null, error }
  }

  const cached = bundleCache.get(caPath)
  if (cached?.key === key) {
    return { bundle: cached.bundle, error: cached.error }
  }

  let pem: string
  try {
    pem = await readFile(caPath, 'utf8')
  } catch {
    // Why: not cached, so a transient lock or a permission fix that keeps size and mtime retries.
    return { bundle: null, error: 'Proxy CA bundle could not be read.' }
  }

  try {
    const blocks = extractPemCertificateBlocks(pem)
    if (!blocks.length) {
      const error = 'Proxy CA bundle contains no PEM certificates.'
      storeBundleCache(caPath, { key, bundle: null, error })
      return { bundle: null, error }
    }
    const anchors = blocks.map((block) => new X509Certificate(block))
    const bundle: ProxyCaBundle = { path: caPath, cacheKey: key, pemBlocks: blocks, anchors }
    storeBundleCache(caPath, { key, bundle, error: null })
    return { bundle, error: null }
  } catch {
    const error = 'Proxy CA bundle contains an invalid PEM certificate.'
    storeBundleCache(caPath, { key, bundle: null, error })
    return { bundle: null, error }
  }
}

export function unbracketHost(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
}

type ParsedProxyDirective = {
  scheme: 'PROXY' | 'HTTPS' | 'SOCKS' | 'SOCKS4' | 'SOCKS5'
  host: string
  port: number
}

function defaultPortForDirectiveScheme(scheme: ParsedProxyDirective['scheme']): number {
  if (scheme === 'HTTPS') {
    return 443
  }
  return scheme === 'PROXY' ? 80 : 1080
}

function parseDirectiveScheme(raw: string): ParsedProxyDirective['scheme'] | null {
  switch (raw.toUpperCase()) {
    case 'PROXY':
      return 'PROXY'
    case 'HTTPS':
      return 'HTTPS'
    case 'SOCKS':
      return 'SOCKS'
    case 'SOCKS4':
      return 'SOCKS4'
    case 'SOCKS5':
      return 'SOCKS5'
    default:
      return null
  }
}

function parseProxyDirective(raw: string): ParsedProxyDirective | null {
  const match = /^(PROXY|HTTPS|SOCKS5|SOCKS4|SOCKS)\s+(\S+)$/i.exec(raw.trim())
  if (!match) {
    return null
  }
  const scheme = parseDirectiveScheme(match[1]!)
  if (!scheme) {
    return null
  }
  try {
    // Why: a non-special scheme keeps an explicit :80 that the http: parser would drop and
    // then replace with the HTTPS or SOCKS default port.
    const parsed = new URL(`orca-proxy://${match[2]!}`)
    if (parsed.username || parsed.password || parsed.pathname || parsed.search || parsed.hash) {
      return null
    }
    const host = unbracketHost(parsed.hostname).toLowerCase()
    const port = parsed.port ? Number(parsed.port) : defaultPortForDirectiveScheme(scheme)
    if (!host || !Number.isInteger(port) || port < 1 || port > 65_535) {
      return null
    }
    return { scheme, host, port }
  } catch {
    return null
  }
}

/** Converts a proxy URL (e.g. http://proxy:8080) or PAC directive into a normalized directive string. */
export function normalizeExpectedProxyDirective(proxyUrlOrDirective: string): string | null {
  const trimmed = proxyUrlOrDirective.trim()
  if (!trimmed) {
    return null
  }
  const asDirective = parseProxyDirective(trimmed)
  if (asDirective) {
    const host = isIP(asDirective.host) === 6 ? `[${asDirective.host}]` : asDirective.host
    return `${asDirective.scheme} ${host}:${asDirective.port}`
  }
  try {
    const url = new URL(trimmed)
    const schemeMap: Record<string, ParsedProxyDirective['scheme']> = {
      'http:': 'PROXY',
      'https:': 'HTTPS',
      'socks:': 'SOCKS',
      'socks4:': 'SOCKS4',
      'socks5:': 'SOCKS5'
    }
    const scheme = schemeMap[url.protocol]
    if (!scheme) {
      return null
    }
    const host = unbracketHost(url.hostname).toLowerCase()
    const port = url.port ? Number(url.port) : defaultPortForDirectiveScheme(scheme)
    if (!host || !Number.isInteger(port) || port < 1 || port > 65_535) {
      return null
    }
    const formattedHost = isIP(host) === 6 ? `[${host}]` : host
    return `${scheme} ${formattedHost}:${port}`
  } catch {
    return null
  }
}

function schemesCompatible(
  resolved: ParsedProxyDirective['scheme'],
  expected: ParsedProxyDirective['scheme']
): boolean {
  if (resolved === expected) {
    return true
  }
  return expected === 'SOCKS' && (resolved === 'SOCKS4' || resolved === 'SOCKS5')
}

/**
 * True only when `resolveProxy()` proves the request routes through the configured proxy
 * with no `DIRECT` bypass or fallback directive.
 */
export function isResolvedProxyMatchingConfigured(
  resolved: string,
  expectedProxy?: string | null
): boolean {
  const directives = resolved
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
  if (directives.length === 0 || directives.some((directive) => /^DIRECT\b/i.test(directive))) {
    return false
  }
  const first = parseProxyDirective(directives[0]!)
  if (!first) {
    return false
  }
  if (!expectedProxy) {
    return true
  }
  const expected = parseProxyDirective(normalizeExpectedProxyDirective(expectedProxy) ?? '')
  if (!expected) {
    return false
  }
  return (
    schemesCompatible(first.scheme, expected.scheme) &&
    first.host === expected.host &&
    first.port === expected.port
  )
}

const MAX_BYPASS_PROBE_PORTS = 16
const BYPASS_RULE_PORT_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:\[[^\]]+\]|[^:/\s]+):(\d{1,5})$/i

/**
 * Ports named by `host:port` bypass rules. Electron's verify request carries no port, so the
 * proc probes each of them too: otherwise a port-qualified bypass could route DIRECT while the
 * default-port probe still reports the configured proxy.
 */
export function collectBypassRuleProbePorts(
  bypassRules: string | null | undefined
): number[] | null {
  const ports = new Set<number>()
  for (const rule of (bypassRules ?? '').split(/[;,\s]+/)) {
    const match = BYPASS_RULE_PORT_RE.exec(rule.trim())
    if (!match) {
      continue
    }
    const port = Number(match[1])
    if (port >= 1 && port <= 65535 && port !== 443) {
      ports.add(port)
    }
  }
  // Fail closed: too many distinct ports to probe means no override at all.
  return ports.size > MAX_BYPASS_PROBE_PORTS ? null : [...ports]
}

export function buildProxyProbeUrlForHost(hostname: string, port?: number): string | null {
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    return null
  }
  const trimmed = hostname.trim()
  if (!trimmed || /[\s/?#@\\]/.test(trimmed)) {
    return null
  }
  const normalized = unbracketHost(trimmed)
  if (!normalized) {
    return null
  }
  const formattedHost = isIP(normalized) === 6 ? `[${normalized}]` : normalized
  try {
    const url = new URL(`https://${formattedHost}${port && port !== 443 ? `:${port}` : ''}/`)
    const parsedHost = unbracketHost(url.hostname).toLowerCase()
    if (isIP(normalized) === 6) {
      if (isIP(parsedHost) !== 6) {
        return null
      }
    } else if (parsedHost !== normalized.toLowerCase()) {
      return null
    }
    return url.href
  } catch {
    return null
  }
}
