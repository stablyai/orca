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

export type TabUrlMatcher = (rawUrl: string) => boolean

export type OrcaTabQueryContext = {
  callerWindowId: number | null
  lastFocusedWindowId: number | null
  windowTypeById: ReadonlyMap<number, string>
  urlMatchers?: readonly TabUrlMatcher[]
}

const WINDOW_ID_NONE = -1
const WINDOW_ID_CURRENT = -2

const ALL_URL_SCHEMES = new Set([
  'http',
  'https',
  'ws',
  'wss',
  'ftp',
  'chrome-extension',
  'chrome',
  'data'
])
const STANDARD_TAB_URL_SCHEMES = new Set([
  '*',
  'http',
  'https',
  'ws',
  'wss',
  'file',
  'ftp',
  'chrome-extension',
  'chrome'
])
const PORTLESS_SCHEMES = new Set(['*', 'file', 'chrome-extension', 'chrome'])
const DEFAULT_PORTS: Record<string, string> = {
  http: '80',
  https: '443',
  ws: '80',
  wss: '443',
  ftp: '21'
}
const TAB_URL_PATTERN =
  /^([A-Za-z*-]+):\/\/(\*|\*\.[^/*:?#@\\\s]+|\[[^\]/*]+\]|[^/*:?#@\\\s]+)?(?::(\d+|\*))?(\/.*)$/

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

function normalizeHostLiteral(rawHost: string): string | null {
  const parsed = URL.parse(`http://${rawHost}/`)
  if (
    !parsed ||
    parsed.hostname === '' ||
    parsed.pathname !== '/' ||
    parsed.port !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    return null
  }
  return parsed.hostname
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
    return (rawUrl) => {
      const parsed = URL.parse(rawUrl)
      return parsed !== null && ALL_URL_SCHEMES.has(parsed.protocol.slice(0, -1))
    }
  }
  if (/^data:/i.test(pattern)) {
    const rest = pattern.slice(5)
    if (rest.length === 0) {
      return null
    }
    const matchRest = compileStarGlob(rest)
    return (rawUrl) => {
      const parsed = URL.parse(rawUrl)
      return parsed?.protocol === 'data:' && matchRest(`${parsed.pathname}${parsed.search}`)
    }
  }
  const match = TAB_URL_PATTERN.exec(pattern)
  if (!match) {
    return null
  }
  const scheme = match[1].toLowerCase()
  const host = match[2] ?? ''
  const port = match[3] ?? '*'
  const patternPath = match[4]
  if (!STANDARD_TAB_URL_SCHEMES.has(scheme)) {
    return null
  }
  if (scheme !== 'file' && host === '') {
    return null
  }
  if (port !== '*' && (PORTLESS_SCHEMES.has(scheme) || Number(port) > 65535)) {
    return null
  }
  // Orca loads all extensions with allowFileAccess: false, so file:// URLs never match.
  if (scheme === 'file') {
    return () => false
  }
  const wantedHost = normalizePatternHost(host)
  if (wantedHost === null) {
    return null
  }
  const normalizedPort = port === '*' ? '*' : String(Number(port))
  const matchPath = compileStarGlob(patternPath)
  return (rawUrl) => {
    const parsed = URL.parse(rawUrl)
    if (!parsed) {
      return false
    }
    const urlScheme = parsed.protocol.slice(0, -1)
    if (urlScheme === 'file') {
      return false
    }
    const schemeMatches =
      scheme === '*' ? ['http', 'https', 'ws', 'wss'].includes(urlScheme) : scheme === urlScheme
    if (!schemeMatches) {
      return false
    }
    const urlHost = parsed.hostname.toLowerCase()
    const hostMatches =
      wantedHost === '*' ||
      (wantedHost.startsWith('*.')
        ? urlHost === wantedHost.slice(2) || urlHost.endsWith(wantedHost.slice(1))
        : urlHost === wantedHost)
    const portMatches =
      normalizedPort === '*' || normalizedPort === (parsed.port || DEFAULT_PORTS[urlScheme])
    const path = `${parsed.pathname || '/'}${parsed.search}`
    // Chromium lets a trailing `/*` match the bare directory too.
    return hostMatches && portMatches && (patternPath === `${path}/*` || matchPath(path))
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
  let urlMatchers = context.urlMatchers
  if (urlMatchers === undefined) {
    const parsed = parseTabQueryUrlPatterns(query.url)
    if (!parsed.ok) {
      return false
    }
    urlMatchers = parsed.matchers
  }
  if (urlMatchers.length > 0) {
    const tabUrl = tab.url
    if (tabUrl === undefined || !urlMatchers.some((match) => match(tabUrl))) {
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
  return query.groupId === undefined || query.groupId === -1
}

/** Audio/mute/autoDiscardable keys Electron answers for loaded tabs; discarded ones are silent and unmuted. */
export function matchesDiscardedTabNativeQuery(query: Record<string, unknown>): boolean {
  return query.audible !== true && query.muted !== true && query.autoDiscardable !== false
}
