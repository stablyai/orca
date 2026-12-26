/** Share primary-limit blocks across gh calls; no imports to avoid runner/prober cycles. */

export type GhRateLimitBucket = 'core' | 'search' | 'graphql'

// Use short fallback blocks until the reset probe learns the true reset time.
const FALLBACK_BLOCK_MS: Record<GhRateLimitBucket, number> = {
  search: 70_000,
  core: 5 * 60_000,
  graphql: 5 * 60_000
}

export function ghRateLimitScopeKey(runtime: string, host: string, accountUser?: string): string {
  const normalizedHost = host.toLowerCase()
  // Preserve login casing so reset probes pass the exact --user value gh expects.
  const trimmedUser = accountUser?.trim()
  return trimmedUser
    ? `${runtime}:${normalizedHost}@${trimmedUser}`
    : `${runtime}:${normalizedHost}`
}

export type GhRateLimitScopeParts =
  | { runtime: 'native'; host: string; accountUser?: string }
  | { runtime: 'wsl'; wslDistro: string; host: string; accountUser?: string }

function splitHostAndUser(value: string): { host: string; accountUser?: string } | null {
  const at = value.indexOf('@')
  if (at === -1) {
    return value ? { host: value } : null
  }
  const host = value.slice(0, at)
  const accountUser = value.slice(at + 1)
  return host && accountUser ? { host, accountUser } : null
}

// Parse beside the builder so reset probes use the blocked host/runtime/account without duplicating the format.
export function parseGhRateLimitScopeKey(scope: string): GhRateLimitScopeParts | null {
  if (scope.startsWith('native:')) {
    const parsed = splitHostAndUser(scope.slice('native:'.length))
    return parsed ? { runtime: 'native', ...parsed } : null
  }
  if (scope.startsWith('wsl:')) {
    // Split only after the distro; host values may contain a port.
    const rest = scope.slice('wsl:'.length)
    const sep = rest.indexOf(':')
    if (sep <= 0 || sep === rest.length - 1) {
      return null
    }
    const parsed = splitHostAndUser(rest.slice(sep + 1))
    return parsed ? { runtime: 'wsl', wslDistro: rest.slice(0, sep), ...parsed } : null
  }
  return null
}

const DEFAULT_SCOPE = ghRateLimitScopeKey('native', 'github.com')
const GH_RATE_LIMIT_BLOCK_MAX_ENTRIES = 1024
const blockedUntilMsByScopeAndBucket = new Map<string, number>()
let resetProbe: ((bucket: GhRateLimitBucket, scope: string) => void) | null = null

function breakerKey(bucket: GhRateLimitBucket, scope = DEFAULT_SCOPE, route?: string): string {
  return route === undefined ? `${scope}\0${bucket}` : `${scope}\0${bucket}\0${route}`
}

// gh api flags that take a separate value, so the endpoint arg can be found.
export const GH_API_VALUE_FLAGS = new Set([
  '--cache',
  '--jq',
  '-q',
  '--method',
  '-X',
  '--field',
  '-F',
  '--raw-field',
  '-f',
  '--header',
  '-H',
  '--hostname',
  '--input',
  '--template',
  '-t',
  '--preview',
  '-p'
])

const GH_API_SHORT_VALUE_FLAGS = new Set(['X', 'f', 'F', 'H', 'q', 't', 'p'])

/** Parses spf13/pflag short clusters (e.g. `-iXPOST`, `-if`, `-HX-Foo:1`) into the first value flag and optional inline value. */
export function parseGhApiShortValueFlag(
  arg: string
): { flag: string; inlineValue?: string } | null {
  if (!arg.startsWith('-') || arg.startsWith('--') || arg.length < 2) {
    return null
  }
  for (let j = 1; j < arg.length; j++) {
    const ch = arg[j]
    if (ch === '=') {
      return null
    }
    if (GH_API_SHORT_VALUE_FLAGS.has(ch)) {
      if (j + 1 === arg.length) {
        return { flag: ch }
      }
      return { flag: ch, inlineValue: arg[j + 1] === '=' ? arg.slice(j + 2) : arg.slice(j + 1) }
    }
  }
  return null
}

export function findGhApiEndpoint(args: readonly string[]): string | null {
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') {
      return args[i + 1] ?? null
    }
    if (!arg.startsWith('-')) {
      return arg
    }
    if (GH_API_VALUE_FLAGS.has(arg)) {
      i++
      continue
    }
    const shortFlag = parseGhApiShortValueFlag(arg)
    if (shortFlag && shortFlag.inlineValue === undefined) {
      i++
    }
  }
  return null
}

// gh serves these over GraphQL; a mixed REST trip (e.g. GHES `pr edit` reviewers) is corrected by the reset probe.
const GH_GRAPHQL_SUBCOMMANDS = new Map<string, ReadonlySet<string>>([
  ['issue', new Set(['close', 'edit', 'list', 'reopen', 'view'])],
  [
    'pr',
    new Set(['checks', 'close', 'create', 'edit', 'list', 'merge', 'ready', 'reopen', 'view'])
  ],
  ['repo', new Set(['view'])]
])

/** Host targeted by an absolute HTTP(S) `gh api` endpoint URL, normalized to its GitHub host. */
export function explicitGhApiEndpointHostname(args: readonly string[]): string | undefined {
  if (args[0] !== 'api') {
    return undefined
  }
  const endpoint = findGhApiEndpoint(args)
  if (!endpoint || !/^https?:\/\//i.test(endpoint)) {
    return undefined
  }
  try {
    const parsed = new URL(endpoint)
    const hostname = parsed.hostname.toLowerCase()
    if (!hostname) {
      return undefined
    }
    if (hostname === 'api.github.com') {
      return 'github.com'
    }
    if (hostname.startsWith('api.') && hostname.endsWith('.ghe.com')) {
      return hostname.slice('api.'.length)
    }
    return parsed.host.toLowerCase()
  } catch {
    return undefined
  }
}

/** Strip origin and GHES `/api/v3` or `/api/graphql` prefixes from a `gh api` endpoint. */
export function normalizeGhApiEndpointPath(endpoint: string): string {
  let path = endpoint
  if (/^https?:\/\//i.test(path)) {
    try {
      const parsed = new URL(path)
      path = `${parsed.pathname}${parsed.search}`
    } catch {
      // Keep raw endpoint when it is not a valid URL.
    }
  }
  path = path.replace(/^\/+/, '')
  if (/^api\/v3(?:\/|\?|$)/i.test(path)) {
    return path.slice('api/v3'.length).replace(/^\/+/, '')
  }
  if (/^api\/graphql(?:\/|\?|$)/i.test(path)) {
    return path.slice('api/'.length)
  }
  return path
}

export function classifyGhRateLimitBucket(args: readonly string[]): GhRateLimitBucket {
  const command = args[0]
  if (command === 'search') {
    return 'search'
  }
  if (command !== 'api') {
    return GH_GRAPHQL_SUBCOMMANDS.get(command)?.has(args[1]) ? 'graphql' : 'core'
  }
  const endpoint = findGhApiEndpoint(args)
  if (!endpoint) {
    return 'core'
  }
  const path = normalizeGhApiEndpointPath(endpoint)
  if (path.startsWith('search/')) {
    return 'search'
  }
  if (path === 'graphql' || path.startsWith('graphql?')) {
    return 'graphql'
  }
  return 'core'
}

/** The endpoint family of a call. One token can have several quota windows per bucket, split by endpoint. */
export function ghRateLimitRoute(args: readonly string[]): string {
  const endpoint = args[0] === 'api' ? findGhApiEndpoint(args) : null
  if (!endpoint) {
    return args.slice(0, 2).join(' ')
  }
  const segments = normalizeGhApiEndpointPath(endpoint).split('?')[0].split('/')
  const [kind, item, sub] = segments[0] === 'repos' ? segments.slice(3) : segments
  if (!kind || kind === 'contents') {
    return kind ?? 'repos'
  }
  // Run and job ids follow the actions family, so they must not split its cooldown.
  return kind === 'actions'
    ? [kind, item].filter(Boolean).join('/')
    : [kind, item && '*', sub].filter(Boolean).join('/')
}

/** Never block rate_limit: it refines the breaker's reset time. */
export function isGhRateLimitProbe(args: readonly string[]): boolean {
  if (args[0] !== 'api') {
    return false
  }
  const endpoint = findGhApiEndpoint(args)
  if (!endpoint) {
    return false
  }
  const path = normalizeGhApiEndpointPath(endpoint)
  return path === 'rate_limit' || path.startsWith('rate_limit?')
}

/** `gh auth token …` is a local keyring read that never reaches the API, so a tripped breaker must not gate it. */
export function isGhLocalOnlyCommand(args: readonly string[]): boolean {
  return args[0] === 'auth' && args[1] === 'token'
}

/** Recognize primary limits (GraphQL says "already exceeded"); secondary limits use Retry-After handling. */
export function isGhPrimaryRateLimitStderr(stderr: string): boolean {
  const s = stderr.toLowerCase()
  return /api rate limit (?:already )?exceeded/.test(s) && !s.includes('secondary rate limit')
}

export function recordGhPrimaryRateLimit(
  bucket: GhRateLimitBucket,
  blockedUntilMs: number,
  scope = DEFAULT_SCOPE,
  route?: string
): void {
  const key = breakerKey(bucket, scope, route)
  const existing = blockedUntilMsByScopeAndBucket.get(key) ?? 0
  // Bound pasted-host state and refresh insertion order so one-off failures cannot grow the map forever.
  blockedUntilMsByScopeAndBucket.delete(key)
  blockedUntilMsByScopeAndBucket.set(key, Math.max(existing, blockedUntilMs))
  while (blockedUntilMsByScopeAndBucket.size > GH_RATE_LIMIT_BLOCK_MAX_ENTRIES) {
    const oldestKey = blockedUntilMsByScopeAndBucket.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    blockedUntilMsByScopeAndBucket.delete(oldestKey)
  }
}

export function clearGhRateLimitBlock(bucket: GhRateLimitBucket, scope = DEFAULT_SCOPE): void {
  blockedUntilMsByScopeAndBucket.delete(breakerKey(bucket, scope))
}

export function getGhRateLimitBlockedUntilMs(
  bucket: GhRateLimitBucket,
  nowMs: number = Date.now(),
  scope = DEFAULT_SCOPE,
  route?: string
): number | null {
  for (const [key, blockedUntil] of blockedUntilMsByScopeAndBucket) {
    if (blockedUntil <= nowMs) {
      blockedUntilMsByScopeAndBucket.delete(key)
    }
  }
  let latest: number | null = null
  for (const key of [
    breakerKey(bucket, scope),
    ...(route === undefined ? [] : [breakerKey(bucket, scope, route)])
  ]) {
    const blockedUntil = blockedUntilMsByScopeAndBucket.get(key)
    if (blockedUntil !== undefined) {
      // Refresh active scopes so one-off hosts evict colder blocks first.
      blockedUntilMsByScopeAndBucket.delete(key)
      blockedUntilMsByScopeAndBucket.set(key, blockedUntil)
      latest = Math.max(latest ?? 0, blockedUntil)
    }
  }
  return latest
}

/** Register the GitHub prober's callback to refine reset times after a breaker trip. */
export function registerGhRateLimitResetProbe(
  probe: ((bucket: GhRateLimitBucket, scope: string) => void) | null
): void {
  resetProbe = probe
}

export function notifyGhPrimaryRateLimit(
  bucket: GhRateLimitBucket,
  scope = DEFAULT_SCOPE,
  route?: string
): void {
  const blockedUntilMs = Date.now() + FALLBACK_BLOCK_MS[bucket]
  recordGhPrimaryRateLimit(bucket, blockedUntilMs, scope)
  if (route !== undefined) {
    // The probe can read a healthy window other than the refused one; it clears only the bucket's block.
    recordGhPrimaryRateLimit(bucket, blockedUntilMs, scope, route)
  }
  try {
    resetProbe?.(bucket, scope)
  } catch {}
}

export function createGhRateLimitBlockedError(
  bucket: GhRateLimitBucket,
  blockedUntilMs: number
): Error & { stderr: string; ghRateLimitBlocked: true } {
  const resetsIn = Math.max(1, Math.ceil((blockedUntilMs - Date.now()) / 1000))
  // Match classifyGhError's rate_limited classification rather than HTTP 403 permission_denied.
  const message = `GitHub API rate limit exceeded (${bucket}); retrying in ~${resetsIn}s without spawning gh.`
  return Object.assign(new Error(message), {
    stderr: message,
    ghRateLimitBlocked: true as const
  })
}

/** @internal — test-only */
export function _resetGhRateLimitBreaker(): void {
  blockedUntilMsByScopeAndBucket.clear()
  resetProbe = null
}
