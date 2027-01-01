import { unrefTimer } from '#shared/timers/unref-timer'

export const MAX_JSON_SCHEMA_BYTES = 2 * 1024 * 1024
const CACHE_TTL_MS = 10 * 60_000
const MAX_CACHED_SCHEMAS = 32
const MAX_INFLIGHT_REMOTE = 16
const FETCH_TIMEOUT_MS = 8_000

const UPGRADEABLE_HTTP_HOSTS = new Set([
  'json-schema.org',
  'www.json-schema.org',
  'json.schemastore.org',
  'www.schemastore.org'
])

function isPrivateOrLocalIpv4(octets: number[]): boolean {
  const [a, b] = octets
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  )
}

function parseDottedIpv4(host: string): number[] | null {
  const parts = host.split('.')
  if (parts.length !== 4) {
    return null
  }
  const nums: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null
    }
    const n = Number(part)
    if (n > 255) {
      return null
    }
    nums.push(n)
  }
  return nums
}

function isBlockedHostname(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.+$/, '')
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true
  }
  // Block all IPv6 literals (including loopback [::1], link-local fe80::, ULA fc00::/fd00::, IPv4-mapped ::ffff:...).
  if (host.startsWith('[') || host.includes(':')) {
    return true
  }
  // Reject integer / hex / octal single-label IPv4 obfuscations (e.g. 2130706433, 0x7f000001).
  if (/^(?:0x[\da-f]+|\d+)$/i.test(host)) {
    return true
  }
  const ipv4 = parseDottedIpv4(host)
  if (ipv4) {
    return isPrivateOrLocalIpv4(ipv4)
  }
  return false
}

/** Validates and normalizes a remote JSON schema URL, blocking cleartext HTTP (except known schema registries), credentials, and loopback/private hosts. */
export function normalizeSafeRemoteSchemaUrl(rawUri: string): string {
  let parsed: URL
  try {
    parsed = new URL(rawUri)
  } catch {
    throw new Error('Invalid remote JSON schema URL')
  }
  if (parsed.username || parsed.password) {
    throw new Error('JSON schema URL must not contain credentials')
  }
  if (parsed.protocol === 'http:') {
    if (UPGRADEABLE_HTTP_HOSTS.has(parsed.hostname.toLowerCase())) {
      parsed.protocol = 'https:'
    } else {
      throw new Error('Remote JSON schemas must use HTTPS')
    }
  } else if (parsed.protocol !== 'https:') {
    throw new Error('Unsupported remote JSON schema URI')
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error('Remote JSON schema host is not allowed')
  }
  return parsed.href
}

export function createJsonSchemaCache(
  load: (uri: string, signal: AbortSignal) => Promise<string>,
  remoteEnabled: () => boolean
): { read(uri: string): Promise<string>; clear(): void } {
  const cache = new Map<
    string,
    { expires: number; settled: boolean; content: Promise<string>; controller: AbortController }
  >()
  let inFlightRemote = 0
  let sweepTimer: ReturnType<typeof setTimeout> | undefined

  const cancelSweepTimer = (): void => {
    if (sweepTimer !== undefined) {
      clearTimeout(sweepTimer)
      sweepTimer = undefined
    }
  }

  const scheduleSweep = (): void => {
    cancelSweepTimer()
    let earliestExpires = Number.POSITIVE_INFINITY
    for (const entry of cache.values()) {
      if (entry.settled && entry.expires < earliestExpires) {
        earliestExpires = entry.expires
      }
    }
    if (!Number.isFinite(earliestExpires)) {
      return
    }
    sweepTimer = setTimeout(
      () => {
        sweepTimer = undefined
        const now = Date.now()
        for (const [key, entry] of cache) {
          if (entry.settled && entry.expires <= now) {
            cache.delete(key)
          }
        }
        scheduleSweep()
      },
      // Clamp after large backward clock jumps so setTimeout never overflows 32-bit signed int.
      Math.min(CACHE_TTL_MS, Math.max(0, earliestExpires - Date.now()))
    )
    unrefTimer(sweepTimer)
  }

  const evictOverflow = (): boolean => {
    let evicted = false
    while (cache.size > MAX_CACHED_SCHEMAS) {
      let victim: string | undefined
      for (const [key, entry] of cache) {
        if (entry.settled) {
          victim = key
          break
        }
      }
      victim ??= cache.keys().next().value
      if (victim === undefined) {
        break
      }
      cache.get(victim)?.controller.abort()
      cache.delete(victim)
      evicted = true
    }
    return evicted
  }

  return {
    async read(uri) {
      const remote = /^https?:/i.test(uri)
      if (remote && !remoteEnabled()) {
        throw new Error('Remote JSON schemas are disabled in Settings > General > Editor.')
      }
      const targetUri = remote ? normalizeSafeRemoteSchemaUrl(uri) : uri
      const cached = remote ? cache.get(targetUri) : undefined
      if (cached && cached.expires > Date.now()) {
        cache.delete(targetUri)
        cache.set(targetUri, cached)
        return cached.content
      }
      if (remote && inFlightRemote >= MAX_INFLIGHT_REMOTE) {
        throw new Error('Too many concurrent remote JSON schema downloads')
      }
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
      const aborted = new Promise<never>((_, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => reject(new Error('JSON schema request cancelled or timed out')),
          { once: true }
        )
      })
      if (remote) {
        inFlightRemote += 1
      }
      const content = Promise.race([load(targetUri, controller.signal), aborted])
        .then((text) => {
          if (new TextEncoder().encode(text).byteLength > MAX_JSON_SCHEMA_BYTES) {
            throw new Error('JSON schema exceeds the 2 MB limit')
          }
          JSON.parse(text)
          return text
        })
        .finally(() => {
          clearTimeout(timer)
          if (remote) {
            inFlightRemote = Math.max(0, inFlightRemote - 1)
          }
        })
      const entry = {
        expires: Date.now() + CACHE_TTL_MS,
        settled: false,
        content,
        controller
      }
      if (remote) {
        const replacedSettled = cache.get(targetUri)?.settled === true
        cache.delete(targetUri)
        cache.set(targetUri, entry)
        if (evictOverflow() || replacedSettled) {
          scheduleSweep()
        }
      }
      try {
        const result = await content
        entry.settled = true
        if (cache.get(targetUri) === entry) {
          scheduleSweep()
        }
        return result
      } catch (error) {
        if (cache.get(targetUri)?.content === content) {
          cache.delete(targetUri)
        }
        throw error
      }
    },
    clear() {
      cancelSweepTimer()
      for (const entry of cache.values()) {
        entry.controller.abort()
      }
      cache.clear()
    }
  }
}

export async function fetchJsonSchema(uri: string, signal: AbortSignal): Promise<string> {
  const safeUrl = normalizeSafeRemoteSchemaUrl(uri)
  // Follow redirects so registries like json.schemastore.org -> www.schemastore.org work; re-validate final response.url below.
  const response = await fetch(safeUrl, {
    signal,
    credentials: 'omit',
    referrerPolicy: 'no-referrer'
  })
  if (response.url) {
    normalizeSafeRemoteSchemaUrl(response.url)
  }
  if (!response.ok) {
    throw new Error(`JSON schema request failed (${response.status})`)
  }
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > MAX_JSON_SCHEMA_BYTES) {
    await response.body?.cancel().catch(() => {})
    throw new Error('JSON schema exceeds the 2 MB limit')
  }
  const reader = response.body?.getReader()
  if (!reader) {
    throw new Error('JSON schema response has no body')
  }
  const chunks: Uint8Array[] = []
  let length = 0
  let completed = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        completed = true
        break
      }
      length += value.byteLength
      if (length > MAX_JSON_SCHEMA_BYTES) {
        throw new Error('JSON schema exceeds the 2 MB limit')
      }
      chunks.push(value)
    }
  } finally {
    if (!completed) {
      await reader.cancel().catch(() => {})
    }
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}
