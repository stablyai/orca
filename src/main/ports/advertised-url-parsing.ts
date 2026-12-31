/* eslint-disable no-control-regex -- Terminal control-sequence parsing intentionally matches raw control bytes. */
import { isCanonicalIpv4Loopback } from '../../shared/network/loopback-address'
import { isPrivateIpv6Address } from '../../shared/network/private-ipv6-address'
import { ESCAPE_SEQUENCE_PATTERN } from '../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { ownRetainedString } from '../../shared/text/own-retained-string'
import type {
  AdvertisedUrl,
  AdvertisedUrlChangeEvent,
  AdvertisedUrlListenerObservation,
  HostKind
} from './advertised-url-watcher'

const PER_PTY_BUFFER_LIMIT = 4096
const PENDING_PRE_BIND_LIMIT = 16 * 1024
/** Bound failed-spawn PTYs that never reach bindPty. */
const MAX_PENDING_ENTRIES = 32
export const MAX_CACHE_ENTRIES = 256
const URL_CANDIDATE_LIMIT = 2048

// Add cursor-move guards to runtime-style ANSI stripping so skipped cells cannot fuse URL fragments.
const OSC_PATTERN = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const UNTERMINATED_OSC_PATTERN = /\x1b\][^\x07\x1b]*$/
// Cursor moves skip existing cells; insert a URL-invalid guard rather than splice fragments.
const CURSOR_MOVE_PATTERN = /\x1b\[[0-?]*[ -/]*[CDGHf]/g
const CURSOR_MOVE_URL_GUARD = '['
const CSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]/g
const CONTROL_PATTERN = /[\x00-\x08\x0b-\x1f\x7f]/g

// URL validates candidates later; exclude terminal punctuation here.
const URL_CANDIDATE_PATTERN = /\bhttps?:\/\/[^\s<>"'`]+/gi

export type CacheKey = string
export type ListenerScanState = { kind: 'absent' } | { kind: 'present'; pid?: number }

export function cacheKey(worktreeId: string, port: number): CacheKey {
  return `${worktreeId}::${port}`
}

export function worktreeIdFromCacheKey(key: CacheKey, port: number): string {
  const suffix = `::${port}`
  return key.endsWith(suffix) ? key.slice(0, -suffix.length) : key
}

export function bufferPendingPtyOutput(
  pending: Map<string, string>,
  ptyId: string,
  chunk: string
): void {
  const prior = pending.get(ptyId) ?? ''
  const combined = prior + chunk
  const merged =
    combined.length > PENDING_PRE_BIND_LIMIT
      ? ownRetainedString(combined.slice(-PENDING_PRE_BIND_LIMIT))
      : combined
  // Reinsert to refresh LRU order before evicting old unbound PTYs.
  pending.delete(ptyId)
  pending.set(ptyId, merged)
  while (pending.size > MAX_PENDING_ENTRIES) {
    const oldest = pending.keys().next().value
    if (oldest === undefined) {
      break
    }
    pending.delete(oldest)
  }
}

export class PtyBuffer {
  private raw = ''

  /** Retain incomplete URL/ANSI tails across PTY chunks; finalize through the last newline. */
  ingest(chunk: string): string {
    let prefix = ''
    // Finish the pending line before a large burst evicts its URL prefix.
    if (this.raw && this.raw.length + chunk.length > PER_PTY_BUFFER_LIMIT) {
      const end = chunk.slice(0, PER_PTY_BUFFER_LIMIT).search(/[\r\n]/)
      const line = this.raw + chunk.slice(0, end + 1)
      // A line break inside an open terminal title does not finish the line.
      if (end !== -1 && !UNTERMINATED_OSC_PATTERN.test(line)) {
        prefix = line
        this.raw = ''
        chunk = chunk.slice(end + 1)
      }
    }
    const chunkHasLineBreak = chunk.includes('\n') || chunk.includes('\r')
    // Keep the suffix directly so oversized chunks never materialize a throwaway full concatenation.
    if (chunk.length >= PER_PTY_BUFFER_LIMIT) {
      const suffix = chunk.slice(-PER_PTY_BUFFER_LIMIT)
      if (chunkHasLineBreak && (suffix.endsWith('\n') || suffix.endsWith('\r'))) {
        this.raw = ''
        const finalized = prefix + suffix
        return mayContainHttpUrl(finalized)
          ? stripTerminalControls(ownRetainedString(finalized))
          : ''
      }
      this.raw = ownRetainedString(suffix)
    } else if (this.raw.length + chunk.length > PER_PTY_BUFFER_LIMIT) {
      this.raw = `${this.raw.slice(-(PER_PTY_BUFFER_LIMIT - chunk.length))}${chunk}`
    } else {
      this.raw += chunk
    }
    if (!chunkHasLineBreak && !prefix) {
      return ''
    }
    const end = chunkHasLineBreak ? lastLineBreak(this.raw) + 1 : 0
    const finalized = prefix + this.raw.slice(0, end)
    this.raw = this.raw.slice(end)
    return mayContainHttpUrl(finalized) ? stripTerminalControls(finalized) : ''
  }
}

function mayContainHttpUrl(text: string): boolean {
  // Control stripping cannot create any character required by an HTTP scheme.
  return (
    (text.includes('h') || text.includes('H')) &&
    (text.includes('t') || text.includes('T')) &&
    (text.includes('p') || text.includes('P')) &&
    text.includes(':') &&
    text.includes('/')
  )
}

function lastLineBreak(text: string): number {
  for (let i = text.length - 1; i >= 0; i--) {
    const ch = text.charCodeAt(i)
    if (ch === 0x0a || ch === 0x0d) {
      return i
    }
  }
  return -1
}

export function stripTerminalControls(text: string): string {
  let out = text
  if (out.includes('\r')) {
    out = out.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  }
  if (out.includes('\x1b')) {
    out = out
      .replace(OSC_PATTERN, '')
      .replace(CURSOR_MOVE_PATTERN, CURSOR_MOVE_URL_GUARD)
      .replace(CSI_PATTERN, '')
      .replace(ESCAPE_SEQUENCE_PATTERN, '')
  }
  return out.replace(CONTROL_PATTERN, '')
}

function isTrailingUrlPunctCode(code: number): boolean {
  return (
    code === 46 ||
    code === 44 ||
    code === 59 ||
    code === 58 ||
    code === 33 ||
    code === 63 ||
    code === 41 ||
    code === 93 ||
    code === 125 ||
    code === 62 ||
    code === 39 ||
    code === 34 ||
    code === 96
  )
}

export function extractUrlCandidates(cleaned: string): URL[] {
  const results: URL[] = []
  for (const match of cleaned.matchAll(URL_CANDIDATE_PATTERN)) {
    const raw = match[0]
    if (raw.length > URL_CANDIDATE_LIMIT) {
      continue
    }
    let end = raw.length
    while (end > 0 && isTrailingUrlPunctCode(raw.charCodeAt(end - 1))) {
      end -= 1
    }
    const candidate = end === raw.length ? raw : raw.slice(0, end)
    // A trimmed ] that makes the URL valid again closed an IPv6 host such as http://[::1].
    const url =
      parseUrl(candidate) ?? (raw.charCodeAt(end) === 93 ? parseUrl(`${candidate}]`) : null)
    if (url) {
      results.push(url)
    }
  }
  return results
}

function parseUrl(candidate: string): URL | null {
  try {
    const url = new URL(candidate)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null
    }
    if (!url.hostname) {
      return null
    }
    return url
  } catch {
    return null
  }
}

export function classifyHost(hostname: string): HostKind {
  // Accept both Node-bracketed and bare IPv6 hostnames.
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (lower === 'localhost' || lower === '::1' || isCanonicalIpv4Loopback(lower)) {
    return 'loopback'
  }
  const ipv4Kind = classifyIpv4(lower)
  if (ipv4Kind !== null) {
    return ipv4Kind
  }
  if (isIpv6(lower)) {
    if (isPrivateIpv6Address(lower)) {
      return 'private-ip'
    }
    return 'public-ip'
  }
  return 'custom'
}

function classifyIpv4(value: string): 'private-ip' | 'public-ip' | null {
  let octetIndex = 0
  let octetValue = 0
  let octetDigits = 0
  let first = 0
  let second = 0
  for (let i = 0; i <= value.length; i += 1) {
    if (i === value.length || value.charCodeAt(i) === 46) {
      if (octetDigits === 0 || octetValue > 255) {
        return null
      }
      if (octetIndex === 0) {
        first = octetValue
      } else if (octetIndex === 1) {
        second = octetValue
      }
      octetIndex += 1
      if (octetIndex > 4) {
        return null
      }
      octetValue = 0
      octetDigits = 0
      continue
    }
    const digit = value.charCodeAt(i) - 48
    if (digit < 0 || digit > 9 || octetDigits >= 3) {
      return null
    }
    octetValue = octetValue * 10 + digit
    octetDigits += 1
  }
  if (octetIndex !== 4) {
    return null
  }
  // 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16 (link-local)
  if (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  ) {
    return 'private-ip'
  }
  return 'public-ip'
}

export function isUnspecifiedHost(hostname: string): boolean {
  const stripped = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return stripped === '0.0.0.0' || stripped === '::' || stripped === '*'
}

function isIpv6(value: string): boolean {
  return value.includes(':') && /^[0-9a-f:]+$/.test(value)
}

function hostKindScore(kind: HostKind): number {
  // Prefer loopback over LAN for same-machine certificate/cookie behavior; custom DNS wins.
  switch (kind) {
    case 'custom':
      return 3
    case 'loopback':
      return 2
    case 'private-ip':
      return 1
    case 'public-ip':
      return 0
  }
}

export function shouldReplace(existing: AdvertisedUrl, candidate: AdvertisedUrl): boolean {
  const oldScore = hostKindScore(existing.hostKind)
  const newScore = hostKindScore(candidate.hostKind)
  if (newScore !== oldScore) {
    return newScore > oldScore
  }
  if (existing.protocol !== candidate.protocol) {
    return candidate.protocol === 'https'
  }
  return candidate.lastSeenAt >= existing.lastSeenAt
}

export function isDefaultPort(protocol: 'http' | 'https', port: number): boolean {
  return (protocol === 'http' && port === 80) || (protocol === 'https' && port === 443)
}

/** Ordinary website links carry no port, so they parse as non-loopback servers on 80/443. */
export function mayBeWebsite({
  hostKind,
  protocol,
  port
}: Pick<AdvertisedUrl, 'hostKind' | 'protocol' | 'port'>): boolean {
  return hostKind !== 'loopback' && isDefaultPort(protocol, port)
}

export function formatHostForOrigin(url: URL): string {
  // Re-bracket bare IPv6 literals from runtimes that strip Node-style brackets.
  const h = url.hostname
  if (h.startsWith('[') && h.endsWith(']')) {
    return h
  }
  if (h.includes(':')) {
    return `[${h}]`
  }
  return h
}

export function observedListenersByPort(
  observations: readonly AdvertisedUrlListenerObservation[]
): Map<number, number | undefined> {
  const observed = new Map<number, number | undefined>()
  for (const observation of observations) {
    const existing = observed.get(observation.port)
    if (!observed.has(observation.port)) {
      observed.set(observation.port, observation.pid)
    } else if (existing !== observation.pid) {
      // Multiple host-specific listeners on one port make PID attribution ambiguous; keep presence only.
      observed.set(observation.port, undefined)
    }
  }
  return observed
}

export function scanStateChanged(previous: ListenerScanState, current: ListenerScanState): boolean {
  if (previous.kind !== current.kind) {
    return true
  }
  if (previous.kind === 'absent' || current.kind === 'absent') {
    return false
  }
  return previous.pid !== undefined && current.pid !== undefined && previous.pid !== current.pid
}

export function dedupeChangeEvents(
  events: readonly AdvertisedUrlChangeEvent[]
): AdvertisedUrlChangeEvent[] {
  const seen = new Set<string>()
  const deduped: AdvertisedUrlChangeEvent[] = []
  for (const event of events) {
    const key = cacheKey(event.worktreeId, event.port)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    deduped.push(event)
  }
  return deduped
}
