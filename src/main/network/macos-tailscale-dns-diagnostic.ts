import { execFile } from 'node:child_process'

const TAILSCALE_MAGIC_DNS = '100.100.100.100'
const CACHE_TTL_MS = 5 * 60 * 1000
const SCUTIL_TIMEOUT_MS = 1500

type DnsDiagnostic = {
  globalNameservers: string[]
}

type CacheEntry = {
  expiresAt: number
  diagnostic: DnsDiagnostic | null
}

let cache: CacheEntry | null = null
// Single-flight latch so concurrent hint lookups share one background scutil run.
let inFlightProbe: Promise<DnsDiagnostic | null> | null = null

// Prefer locale-independent error codes; broad candidates only reread cached state, while misses hide useful hints.
const NETWORK_LOOKUP_FAILURE_RE =
  /\b(?:ENOTFOUND|ENODATA|EAI_AGAIN|EAI_FAIL|EAI_NODATA|EAI_NONAME|ESERVFAIL|ERR_NAME_NOT_RESOLVED|ERR_NAME_RESOLUTION_FAILED|getaddrinfo)\b|lookup address|nodename nor servname|name resolution|name or service not known|no address associated with hostname|(?:could not|couldn't|cannot|can't|unable to|failed to) resolve|dns|websocket|connection refused/i

const MAGIC_DNS_HINT =
  'macOS is using Tailscale MagicDNS (100.100.100.100) as the only global DNS resolver; add an upstream DNS server to the active network service or configure Tailscale global nameservers, then retry.'

/** Probe admission and hint display must share eligibility so genuine DNS failures retain diagnostics. */
export function isMacTailscaleDnsHintCandidate(message: string, detail?: string | null): boolean {
  // Avoid matching the hint’s own DNS text on repeated wrapping.
  if (message.endsWith(MAGIC_DNS_HINT)) {
    return false
  }
  return NETWORK_LOOKUP_FAILURE_RE.test(`${message}\n${detail ?? ''}`)
}

function globalDnsSection(scutilOutput: string): string {
  const scopedStart = scutilOutput.indexOf('\nDNS configuration (for scoped queries)')
  return scopedStart !== -1 ? scutilOutput.slice(0, scopedStart) : scutilOutput
}

export function parseMacTailscaleDnsDiagnostic(scutilOutput: string): DnsDiagnostic | null {
  const globalSection = globalDnsSection(scutilOutput)
  const nameservers = [
    ...new Set(
      Array.from(globalSection.matchAll(/nameserver\[\d+\]\s*:\s*([^\s]+)/g), (match) =>
        match[1].trim()
      )
    )
  ]

  if (nameservers.length === 0) {
    return null
  }
  if (!nameservers.every((nameserver) => nameserver === TAILSCALE_MAGIC_DNS)) {
    return null
  }

  return { globalNameservers: nameservers }
}

/** Runs scutil asynchronously and stores the result in the cache. Never blocks the caller. */
function probeMacTailscaleDnsDiagnostic(): Promise<DnsDiagnostic | null> {
  if (inFlightProbe) {
    return inFlightProbe
  }
  inFlightProbe = new Promise<DnsDiagnostic | null>((resolve) => {
    execFile(
      '/usr/sbin/scutil',
      ['--dns'],
      { encoding: 'utf8', timeout: SCUTIL_TIMEOUT_MS },
      (error, stdout) => {
        let diagnostic: DnsDiagnostic | null = null
        if (!error) {
          try {
            diagnostic = parseMacTailscaleDnsDiagnostic(String(stdout))
          } catch {
            diagnostic = null
          }
        }
        cache = { diagnostic, expiresAt: Date.now() + CACHE_TTL_MS }
        inFlightProbe = null
        resolve(diagnostic)
      }
    )
  })
  return inFlightProbe
}

/**
 * Returns the cached diagnostic synchronously. A missing or expired entry starts a
 * background refresh; the stale value (or null on a cold cache) is returned immediately.
 */
function readMacTailscaleDnsDiagnostic(): DnsDiagnostic | null {
  if (process.platform !== 'darwin') {
    return null
  }
  const now = Date.now()
  if (cache && cache.expiresAt > now) {
    return cache.diagnostic
  }
  void probeMacTailscaleDnsDiagnostic()
  return cache?.diagnostic ?? null
}

// Provider-owned transports prevent direct repair; explain the macOS resolver state instead.
function appendMagicDnsHint(message: string, diagnostic: DnsDiagnostic | null): string {
  return diagnostic ? `${message} ${MAGIC_DNS_HINT}` : message
}

export function withMacTailscaleDnsHintForDiagnostic(
  message: string,
  detail: string | null | undefined,
  diagnostic: DnsDiagnostic | null
): string {
  return isMacTailscaleDnsHintCandidate(message, detail)
    ? appendMagicDnsHint(message, diagnostic)
    : message
}

export function withMacTailscaleDnsHint(message: string, detail?: string | null): string {
  if (process.platform !== 'darwin') {
    return message
  }
  if (!isMacTailscaleDnsHintCandidate(message, detail)) {
    return message
  }
  return appendMagicDnsHint(message, readMacTailscaleDnsDiagnostic())
}

/** Test-only: primes the background probe and resolves once it has settled. */
export function refreshMacTailscaleDnsDiagnosticForTests(): Promise<DnsDiagnostic | null> {
  return probeMacTailscaleDnsDiagnostic()
}

/** Test-only: clears the cache and any in-flight probe. */
export function resetMacTailscaleDnsDiagnosticForTests(): void {
  cache = null
  inFlightProbe = null
}
