/**
 * Listener filters, checked in the preload's isolated world for the main-world installer (which
 * must stay self-contained): webNavigation's events.UrlFilter lists and webRequest's RequestFilter.
 */

import { matchesExtensionMatchPattern } from '#shared/browser/extensions/browser-extension-match-pattern'
import { BoundedMap } from '#shared/collections/bounded-map'

type Fields = Record<string, unknown>

const isObject = (value: unknown): value is Fields => value !== null && typeof value === 'object'

// Chromium's url::DefaultPortForScheme; other schemes without an explicit port have no port.
const DEFAULT_PORTS = new Map<string, number>([
  ['http:', 80],
  ['https:', 443],
  ['ws:', 80],
  ['wss:', 443],
  ['ftp:', 21]
])

// Chromium's URLMatcher compares hosts as `.host.`: one leading dot, trailing dots collapsed to one.
const withLeadingDot = (value: string): string => (value.startsWith('.') ? value : `.${value}`)
const withTrailingDot = (value: string): string => {
  let end = value.length
  while (end > 0 && value[end - 1] === '.') {
    end--
  }
  return `${value.slice(0, end)}.`
}

// Why: Chromium matches with RE2; JS misreads or rejects RE2-only syntax, so such a condition is
// not filtered on rather than dropping events Chromium delivers.
const re2OnlySyntax = /(?<!\\)(?:\\\\)*(?:\\[ACPQpz]|\\x\{|\(\?P<)|\[:[a-z]+:\]/
type CompiledPattern = RegExp | 'unsupported' | 'invalid'
const compiledPatterns = new BoundedMap<string, CompiledPattern>({
  maxEntries: 4096,
  maxBytes: 1024 * 1024,
  sizeOf: (_compiled, pattern) => pattern.length * 2
})
const compilePattern = (pattern: string): CompiledPattern => {
  if (re2OnlySyntax.test(pattern)) {
    return 'unsupported'
  }
  const flags = /^\(\?([ims]+)\)/.exec(pattern)
  try {
    return flags ? new RegExp(pattern.slice(flags[0].length), flags[1]) : new RegExp(pattern)
  } catch {
    return 'invalid'
  }
}
const matchesPattern = (pattern: string, input: string, invalidResult: boolean): boolean => {
  let regex = compiledPatterns.get(pattern)
  if (regex === undefined) {
    regex = compilePattern(pattern)
    compiledPatterns.set(pattern, regex)
  }
  if (regex === 'unsupported') {
    return true
  }
  return regex === 'invalid' ? invalidResult : regex.test(input)
}

// Chromium's originAndPathMatches input: the URL without credentials, query and fragment. Not
// `origin + pathname`, since origin is 'null' for file: and other opaque-origin URLs.
const toOriginAndPath = (url: URL): string => {
  const stripped = new URL(url)
  stripped.username = ''
  stripped.password = ''
  stripped.search = ''
  stripped.hash = ''
  return stripped.href
}

const matchesUrlFilter = (rawUrl: string, filter: unknown): boolean => {
  if (!isObject(filter)) {
    return true
  }
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }
  const host = url.hostname
  const canonicalHost = withLeadingDot(withTrailingDot(host))
  const path = url.pathname
  const query = url.search.replace(/^\?/, '')
  const plain = rawUrl.split('#')[0]
  // Why: `search` is '' for both `/x` and `/x?`, but Chromium's query anchors need a query present.
  const hasQuery = query !== '' || plain.endsWith('?')
  // Chromium drops one leading '?' from query patterns; on suffix/contains it also anchors the start.
  const queryEquals = (value: string): boolean => hasQuery && query === value.replace(/^\?/, '')
  const queryPrefix = (value: string): boolean =>
    hasQuery && query.startsWith(value.replace(/^\?/, ''))
  const checks: Record<string, (value: string) => boolean> = {
    hostContains: (value) => `.${host}`.includes(value),
    hostEquals: (value) => canonicalHost === withLeadingDot(withTrailingDot(value)),
    hostPrefix: (value) => canonicalHost.startsWith(withLeadingDot(value)),
    hostSuffix: (value) => canonicalHost.endsWith(withTrailingDot(value)),
    pathContains: (value) => path.includes(value),
    pathEquals: (value) => path === value,
    pathPrefix: (value) => path.startsWith(value),
    pathSuffix: (value) => path.endsWith(value),
    queryContains: (value) => (value.startsWith('?') ? queryPrefix(value) : query.includes(value)),
    queryEquals,
    queryPrefix,
    querySuffix: (value) =>
      value.startsWith('?') ? queryEquals(value) : hasQuery && query.endsWith(value),
    urlContains: (value) => plain.includes(value),
    urlEquals: (value) => plain === value,
    urlPrefix: (value) => plain.startsWith(value),
    urlSuffix: (value) => plain.endsWith(value),
    // Why: Chromium never delivers to an invalid urlMatches regex; originAndPathMatches fails open so a
    // JS-rejected RE2 pattern drops nothing.
    urlMatches: (value) => matchesPattern(value, plain, false),
    originAndPathMatches: (value) => matchesPattern(value, toOriginAndPath(url), true)
  }
  for (const [key, value] of Object.entries(filter)) {
    if (key === 'schemes' && Array.isArray(value) && !value.includes(url.protocol.slice(0, -1))) {
      return false
    }
    if (key === 'ports' && Array.isArray(value)) {
      const port = url.port !== '' ? Number(url.port) : DEFAULT_PORTS.get(url.protocol)
      const ok =
        port !== undefined &&
        value.some((entry) =>
          Array.isArray(entry) ? port >= entry[0] && port <= entry[1] : entry === port
        )
      if (!ok) {
        return false
      }
    }
    if (typeof value === 'string' && checks[key] && !checks[key](value)) {
      return false
    }
  }
  return true
}
const passesRequestFilter = (args: unknown[], filter: unknown): boolean => {
  const details = args[0]
  if (!isObject(filter) || !isObject(details) || typeof details.url !== 'string') {
    return true
  }
  const url = details.url
  if (
    Array.isArray(filter.urls) &&
    !filter.urls.some(
      (pattern) => typeof pattern === 'string' && matchesExtensionMatchPattern(pattern, url)
    )
  ) {
    return false
  }
  if (Array.isArray(filter.types) && !filter.types.includes(details.type)) {
    return false
  }
  if (typeof filter.tabId === 'number' && filter.tabId !== -1 && filter.tabId !== details.tabId) {
    return false
  }
  return (
    typeof filter.windowId !== 'number' ||
    filter.windowId === -1 ||
    filter.windowId === details.windowId
  )
}
export const passesBrowserExtensionEventFilter = (
  namespace: string,
  args: unknown[],
  filter: unknown
): boolean => {
  if (namespace === 'webRequest') {
    return passesRequestFilter(args, filter)
  }
  if (!isObject(filter) || !Array.isArray(filter.url)) {
    return true
  }
  const details = args[0]
  const url = isObject(details) ? details.url : undefined
  return typeof url === 'string' && filter.url.some((entry) => matchesUrlFilter(url, entry))
}
