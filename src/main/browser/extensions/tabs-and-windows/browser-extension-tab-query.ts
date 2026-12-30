/// <reference types="chrome" />
import { matchesChromiumPattern } from '../chromium-match-pattern'

/** Query keys Orca answers; the preload strips them before Electron's native query runs. */
export type OrcaTabQuery = {
  url?: string | string[]
  title?: string
  active?: boolean
  highlighted?: boolean
  currentWindow?: boolean
  lastFocusedWindow?: boolean
  windowId?: number
  windowType?: string
  status?: string
  index?: number
  pinned?: boolean
  discarded?: boolean
  frozen?: boolean
  groupId?: number
}

type TabUrlTarget = { url: URL; path: string; decodedPath: () => string }

export type TabUrlMatcher = (target: TabUrlTarget) => boolean

export type OrcaTabQueryContext = {
  callerWindowId: number | null
  lastFocusedWindowId: number | null
  windowTypeById: ReadonlyMap<number, string>
  urlMatchers?: readonly TabUrlMatcher[]
}

const WINDOW_ID_NONE = -1
const WINDOW_ID_CURRENT = -2

// Chromium's registered standard schemes (written `scheme://`); every other scheme takes a bare `:`.
const STANDARD_SCHEMES = new Set([
  '*',
  'http',
  'https',
  'ws',
  'wss',
  'file',
  'ftp',
  'filesystem',
  'chrome-extension',
  'chrome',
  'chrome-untrusted',
  'chrome-error',
  'devtools'
])
const DEFAULT_PORTS: Record<string, string> = {
  http: '80',
  https: '443',
  ws: '80',
  wss: '443',
  ftp: '21'
}
const HOST_PORT_PATH_PATTERN =
  /^(\*|\*\.[^/*:?#@\\\s]+|\[[^\]/*]+\]|[^/*:?#@\\\s]+)(?::(\d+|\*))?(\/.*)$/s
// Runs Chromium's UnescapeRule::NORMAL decodes: UTF-8 characters and URL-safe ASCII, never `/?#%&` etc.
const DECODABLE_ESCAPES =
  /(?:%(?:2[2d]|3[\dce]|[46][1-9a-f]|[57][\da]|5f|7e|(?:c[2-9a-f]|d[\da-f]|(?:e[\da-f]|f[0-4]%[89ab][\da-f])%[89ab][\da-f])%[89ab][\da-f]))+/gi

/** Compiles a `*`-only glob matcher (URLPattern paths treat `?` and `\` as literals). */
function compileStarGlob(pattern: string): (text: string) => boolean {
  const parts = pattern.split('*')
  if (parts.length === 1) {
    return (text) => text === pattern
  }
  const prefix = parts[0]
  const suffix = parts.at(-1) ?? ''
  const middle = parts.slice(1, -1).filter((part) => part.length > 0)
  return (text) => {
    if (
      text.length < prefix.length + suffix.length ||
      !text.startsWith(prefix) ||
      !text.endsWith(suffix)
    ) {
      return false
    }
    let pos = prefix.length
    const end = text.length - suffix.length
    for (const part of middle) {
      const idx = text.indexOf(part, pos)
      if (idx === -1 || idx + part.length > end) {
        return false
      }
      pos = idx + part.length
    }
    return true
  }
}

function decodePathEscapes(path: string): string {
  return path.replace(DECODABLE_ESCAPES, (escapes) => {
    try {
      return decodeURIComponent(escapes)
    } catch {
      return escapes
    }
  })
}

/** Chromium's URLPattern::MatchesPath: compares raw or decoded forms; `/dir/*` also matches `/dir`. */
function compileUrlPath(patternPath: string): TabUrlMatcher {
  const decodedPattern = decodePathEscapes(patternPath)
  const matchRaw = compileStarGlob(patternPath)
  const matchDecoded = compileStarGlob(decodedPattern)
  return (target) => {
    if (matchRaw(target.path)) {
      return true
    }
    const decodedPath = target.decodedPath()
    return decodedPattern === `${decodedPath}/*` || matchDecoded(decodedPath)
  }
}

/** Parses and decodes a tab URL at most once, however many patterns test it. */
function parseTabUrlTarget(rawUrl: string): TabUrlTarget | null {
  const url = URL.parse(rawUrl)
  if (!url) {
    return null
  }
  // URL.search is '' for a bare `?`, which Chromium's PathForRequest keeps.
  const search = url.search || (url.href.split('#', 1)[0].endsWith('?') ? '?' : '')
  const path = `${url.pathname || '/'}${search}`
  let decodedPath: string | undefined
  return { url, path, decodedPath: () => (decodedPath ??= decodePathEscapes(path)) }
}

function trimTrailingDots(host: string): string {
  let end = host.length
  while (host[end - 1] === '.') {
    end--
  }
  return host.slice(0, end)
}

/** Canonical host without trailing dots; null when invalid or only dots, as in URLPattern::Parse. */
function normalizeHostLiteral(rawHost: string): string | null {
  const parsed = URL.parse(`http://${rawHost}/`)
  if (
    !parsed ||
    parsed.pathname !== '/' ||
    parsed.port !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    return null
  }
  const host = trimTrailingDots(parsed.hostname)
  // Trimming can expose an invalid host, such as an out-of-range IPv4 address.
  return host === parsed.hostname ? host : normalizeHostLiteral(host)
}

function normalizePatternHost(host: string): string | null {
  if (host === '*') {
    return '*'
  }
  if (host.startsWith('*.')) {
    const base = host.slice(2)
    if (base.startsWith('[')) {
      return null
    }
    const normalized = normalizeHostLiteral(base)
    return normalized ? `*.${normalized}` : null
  }
  return normalizeHostLiteral(host)
}

/**
 * Compiles one Chrome `tabs.query({ url })` match pattern (Chromium `URLPattern::SCHEME_ALL`).
 * Null when invalid; `file:` patterns parse as valid but match nothing (`allowFileAccess: false`).
 */
function compileTabQueryUrlPattern(pattern: string): TabUrlMatcher | null {
  if (pattern === '<all_urls>') {
    return ({ url }) => url.protocol !== 'file:'
  }
  const separator = pattern.includes('://') ? '://' : ':'
  const schemeEnd = pattern.indexOf(separator)
  if (schemeEnd === -1) {
    return null
  }
  const scheme = pattern.slice(0, schemeEnd).toLowerCase()
  const rest = pattern.slice(schemeEnd + separator.length)
  const isStandard = STANDARD_SCHEMES.has(scheme)
  if (rest === '' || isStandard !== (separator === '://')) {
    return null
  }
  // Orca loads all extensions with allowFileAccess: false, so file:// URLs never match.
  if (scheme === 'file') {
    return () => false
  }
  if (!isStandard) {
    const matchPath = compileUrlPath(rest)
    return (target) => target.url.protocol === `${scheme}:` && matchPath(target)
  }
  const match = HOST_PORT_PATH_PATTERN.exec(rest)
  if (!match) {
    return null
  }
  const port = match[2] ?? '*'
  if (port !== '*' && (!(scheme in DEFAULT_PORTS) || Number(port) > 65535)) {
    return null
  }
  const wantedHost = normalizePatternHost(match[1])
  if (wantedHost === null) {
    return null
  }
  const normalizedPort = port === '*' ? '*' : String(Number(port))
  const matchPath = compileUrlPath(match[3])
  return (target) => {
    const { url } = target
    const urlScheme = url.protocol.slice(0, -1)
    const schemeMatches =
      scheme === '*' ? ['http', 'https', 'ws', 'wss'].includes(urlScheme) : scheme === urlScheme
    if (!schemeMatches) {
      return false
    }
    const urlHost = trimTrailingDots(url.hostname.toLowerCase())
    const hostMatches =
      wantedHost === '*' ||
      (wantedHost.startsWith('*.')
        ? urlHost === wantedHost.slice(2) || urlHost.endsWith(wantedHost.slice(1))
        : urlHost === wantedHost)
    const portMatches =
      normalizedPort === '*' || normalizedPort === (url.port || DEFAULT_PORTS[urlScheme])
    return hostMatches && portMatches && matchPath(target)
  }
}

export function parseTabQueryUrlPatterns(
  url: string | string[] | undefined
): { ok: true; matchers: TabUrlMatcher[] } | { ok: false; pattern: string } {
  if (url === undefined) {
    return { ok: true, matchers: [] }
  }
  const patterns = typeof url === 'string' ? [url] : url
  const matchers: TabUrlMatcher[] = []
  for (const pattern of patterns) {
    const compiled = compileTabQueryUrlPattern(pattern)
    if (!compiled) {
      return { ok: false, pattern }
    }
    matchers.push(compiled)
  }
  return { ok: true, matchers }
}

function windowMatches(
  flag: boolean | undefined,
  windowId: number,
  wanted: number | null
): boolean {
  return flag === undefined || (wanted !== null && windowId === wanted) === flag
}

/** chrome.tabs.query semantics for the fields Orca owns (url/title, window, activation, status). */
export function matchesOrcaTabQuery(
  tab: chrome.tabs.Tab,
  query: OrcaTabQuery,
  context: OrcaTabQueryContext
): boolean {
  if (query.active !== undefined && tab.active !== query.active) {
    return false
  }
  if (query.highlighted !== undefined && tab.highlighted !== query.highlighted) {
    return false
  }
  if (!windowMatches(query.currentWindow, tab.windowId, context.callerWindowId)) {
    return false
  }
  if (!windowMatches(query.lastFocusedWindow, tab.windowId, context.lastFocusedWindowId)) {
    return false
  }
  if (query.windowId !== undefined && query.windowId !== WINDOW_ID_NONE) {
    const wanted = query.windowId === WINDOW_ID_CURRENT ? context.callerWindowId : query.windowId
    if (tab.windowId !== wanted) {
      return false
    }
  }
  if (
    query.windowType !== undefined &&
    context.windowTypeById.get(tab.windowId) !== query.windowType
  ) {
    return false
  }
  if (query.status !== undefined && tab.status !== query.status) {
    return false
  }
  if (query.index !== undefined && tab.index !== query.index) {
    return false
  }
  if (query.discarded !== undefined && tab.discarded !== query.discarded) {
    return false
  }
  // Orca has no pinned, frozen or grouped tabs.
  if (query.pinned === true || query.frozen === true) {
    return false
  }
  if (query.groupId !== undefined && query.groupId !== -1) {
    return false
  }
  // Last: long tab URLs and titles are the only costly comparisons.
  let urlMatchers = context.urlMatchers
  if (urlMatchers === undefined) {
    const parsed = parseTabQueryUrlPatterns(query.url)
    if (!parsed.ok) {
      return false
    }
    urlMatchers = parsed.matchers
  }
  if (urlMatchers.length > 0) {
    const target = tab.url === undefined ? null : parseTabUrlTarget(tab.url)
    if (!target || !urlMatchers.some((match) => match(target))) {
      return false
    }
  }
  if (
    query.title !== undefined &&
    query.title !== '' &&
    (tab.title === undefined || !matchesChromiumPattern(tab.title, query.title))
  ) {
    return false
  }
  return true
}

/** Audio/mute/autoDiscardable keys Electron answers for loaded tabs; discarded ones are silent and unmuted. */
export function matchesDiscardedTabNativeQuery(query: Record<string, unknown>): boolean {
  return query.audible !== true && query.muted !== true && query.autoDiscardable !== false
}
