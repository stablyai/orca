import { useSyncExternalStore } from 'react'
import type { parse as ParseDomain } from 'tldts'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  classifySchemeLessLocalDevAddress,
  LOCAL_DOMAIN_PATTERN
} from '#shared/browser/navigation/browser-url'
import { IPV4_PATTERN } from '#shared/browser/navigation/http-default-local-host'
import { parseLocalFileUrl } from '#shared/file-links/html-file-url'
import { createListenerSet } from '#shared/collections/listener-set'

// Real top-level domains (`bun.sh`, `docs.rs`) stay hosts, except `.md`, `.py` and `.java`.
const HOST_FILE_EXTENSIONS = new Set(
  `abap adoc apex astro bash bat bazel bzl cfg cjs clj cls cmake cmd conf config
    containerfile cpp cs cscfg csdef cshtml csproj css csv cts cuh cxx dart dbproj diff
    dockerfile ebuild eclass edn entitlements env erl ex excalidraw exs fs fsproj gemspec
    geojson gjs go gql gradle graphql groovy gsh gts gvy hbs hcl hh hml hpp hrl hs htm html
    hxx ini inl ino ipp ipynb java jenkinsfile jl js json jsonc jsonl jsp jspf jsx just ksh kt
    kts lean less liquid lock log lua make markdown md mdx mermaid mjs mmd mod mts ndjson nim
    nimble nims nix nuspec patch php phtml plist podspec prisma proj projitems proto pubxml
    pug py pyi pyw qmd rake rb resw resx rmarkdown rmd rss rst sass sbt scala scss shproj sln
    slnx smk sol sql sqlproj storyboard sum svelte svg svh swift tex tfstate tfvars toml tpp
    trigger ts tsv tsx twig txt typ vb vbproj vcxproj vh vue webmanifest wixproj wsdl xcscheme
    xhtml xib xml xsd xsl yaml yml zig zsh`.split(/\s+/)
)

const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i
const HTTP_SCHEME_PATTERN = /^https?:\/\//i
const FILE_SCHEME_PATTERN = /^file:\/\//i
const BRACKETED_IPV6_ATTEMPT_PATTERN = /^\[[0-9a-f:]+\](?::[^/?#]*)?(?:[/?#].*)?$/i
const SCHEME_PREFIX_PATTERN = /^[a-z][a-z0-9+.-]*:/i
const SCHEME_WITH_SLASHES_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i

type ExplicitUrlClassification =
  | { kind: 'blocked'; message: string }
  | { kind: 'explicit-url'; url: string }
  | { kind: 'file-url'; filePath: string; hash?: string }

type HostUrlClassification =
  | { kind: 'blocked'; message: string }
  | { kind: 'host-url'; url: string }

type HostUrlClassificationOptions = {
  /** Require a listed suffix even without a path, so `App.vue` is not a host. */
  requireListedDomain?: boolean
}

function invalidUrl(t: Translate = translate): { kind: 'blocked'; message: string } {
  return {
    kind: 'blocked',
    message: t(
      'auto.components.tab.bar.tab.create.entry.classifier.90eb94dc48',
      'Enter an http:// or https:// URL.'
    )
  }
}

function parseHttpUrl(query: string, t?: Translate): ExplicitUrlClassification {
  try {
    const url = new URL(query)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname
      ? { kind: 'explicit-url', url: url.href }
      : invalidUrl(t)
  } catch {
    return invalidUrl(t)
  }
}

type ListedDomainParserStatus = 'idle' | 'loading' | 'loaded' | 'failed'

const PARSER_RETRY_COOLDOWN_MS = 5_000

let parseDomainFn: typeof ParseDomain | null = null
let parseDomainLoadPromise: Promise<boolean> | null = null
let parserStatus: ListedDomainParserStatus = 'idle'
let parserFailedAt = 0
const parserReadyListeners = createListenerSet()

function getListedDomainParserStatus(): ListedDomainParserStatus {
  return parserStatus
}

/** Triggers a re-render once the lazily loaded ICANN public-suffix parser resolves or fails. */
export function useListedDomainParserReady(): ListedDomainParserStatus {
  return useSyncExternalStore(
    parserReadyListeners.subscribe,
    getListedDomainParserStatus,
    getListedDomainParserStatus
  )
}

/** Load `tldts` only when a dotted host candidate actually needs ICANN suffix classification. */
export function ensureListedDomainParserLoaded(): Promise<boolean> {
  if (parseDomainFn) {
    return Promise.resolve(true)
  }
  if (!parseDomainLoadPromise) {
    if (parserStatus === 'failed' && Date.now() - parserFailedAt < PARSER_RETRY_COOLDOWN_MS) {
      return Promise.resolve(false)
    }
    parserStatus = 'loading'
    parseDomainLoadPromise = import('tldts')
      .then((mod) => {
        parseDomainFn = mod.parse
        parserStatus = 'loaded'
        parserReadyListeners.notify()
        return true
      })
      .catch(() => {
        parseDomainLoadPromise = null
        parserFailedAt = Date.now()
        parserStatus = 'failed'
        parserReadyListeners.notify()
        return false
      })
  }
  return parseDomainLoadPromise
}

// Hosting-provider suffixes such as `github.io` are themselves registrable ICANN domains.
function isListedDomain(host: string): boolean {
  if (!parseDomainFn) {
    void ensureListedDomainParserLoaded()
    return false
  }
  const parsed = parseDomainFn(host.toLowerCase(), {
    allowPrivateDomains: false,
    extractHostname: false,
    detectIp: false,
    validateHostname: false
  })
  return parsed.domain !== null && parsed.isIcann === true
}

export function needsLocalDomainFileCheck(query: string): boolean {
  // Bare DNS names and host:port already navigate without a file index.
  return (
    LOCAL_DOMAIN_PATTERN.test(query) &&
    !DOMAIN_PATTERN.test(query.replace(/:\d+$/, '')) &&
    classifySchemeLessLocalDevAddress(query, true) !== null
  )
}

export function isLocalDomainFilePathCandidate(query: string): boolean {
  const trimmed = query.trim()
  const slashIndex = trimmed.indexOf('/')
  if (slashIndex <= 0 || /[?#]/.test(trimmed)) {
    return false
  }
  const authority = trimmed.slice(0, slashIndex)
  if (authority.includes(':') || authority.endsWith('.')) {
    return false
  }
  return (
    LOCAL_DOMAIN_PATTERN.test(trimmed) && classifySchemeLessLocalDevAddress(trimmed, true) !== null
  )
}

function splitHostCandidate(
  query: string,
  requireListedDomain = false
): { host: string; port: string | null } | null {
  if (/[\\\s]/.test(query)) {
    return null
  }

  // Parse authority before path/query/hash so domain URLs remain navigations; exact files can still win later.
  const authorityEnd = query.search(/[/?#]/)
  const authority = authorityEnd === -1 ? query : query.slice(0, authorityEnd)
  const colonIndex = authority.indexOf(':')
  const host = colonIndex === -1 ? authority : authority.slice(0, colonIndex)
  const port = colonIndex === -1 ? null : authority.slice(colonIndex + 1)
  const extension = host.split('.').pop()?.toLowerCase() ?? ''
  if (HOST_FILE_EXTENSIONS.has(extension)) {
    return null
  }
  if (
    host.toLowerCase() !== 'localhost' &&
    !IPV4_PATTERN.test(host) &&
    (!DOMAIN_PATTERN.test(host) ||
      ((authorityEnd !== -1 || requireListedDomain) && !isListedDomain(host)))
  ) {
    return null
  }
  return { host, port }
}

function hasSourceExtensionBeforeColon(query: string): boolean {
  const colonIndex = query.indexOf(':')
  if (colonIndex === -1) {
    return false
  }
  const extension = query.slice(0, colonIndex).split('.').pop()?.toLowerCase() ?? ''
  return HOST_FILE_EXTENSIONS.has(extension)
}

function isAmbiguousHostDomainCandidate(query: string, requireListedDomain = false): boolean {
  if (parseDomainFn || /[\\\s]/.test(query)) {
    return false
  }
  const authorityEnd = query.search(/[/?#]/)
  const authority = authorityEnd === -1 ? query : query.slice(0, authorityEnd)
  const colonIndex = authority.indexOf(':')
  const host = colonIndex === -1 ? authority : authority.slice(0, colonIndex)
  const extension = host.split('.').pop()?.toLowerCase() ?? ''
  if (
    HOST_FILE_EXTENSIONS.has(extension) ||
    host.toLowerCase() === 'localhost' ||
    IPV4_PATTERN.test(host) ||
    !DOMAIN_PATTERN.test(host)
  ) {
    return false
  }
  return authorityEnd !== -1 || requireListedDomain
}

function needsListedDomainLookup(query: string, requireListedDomain = false): boolean {
  if (!isAmbiguousHostDomainCandidate(query, requireListedDomain)) {
    return false
  }
  void ensureListedDomainParserLoaded()
  return true
}

/**
 * Classifies whether a dotted host candidate is blocked on the lazy ICANN suffix parser:
 * `'loading'` while importing, `'failed'` when import failed (blocks ambiguous `new-file` writes while allowing local files),
 * or `'ready'` when classification can proceed normally.
 */
export function getHostClassificationReadiness(
  query: string,
  options: HostUrlClassificationOptions = {}
): 'ready' | 'loading' | 'failed' {
  if (
    HTTP_SCHEME_PATTERN.test(query) ||
    FILE_SCHEME_PATTERN.test(query) ||
    SCHEME_WITH_SLASHES_PATTERN.test(query) ||
    classifySchemeLessLocalDevAddress(query, !options.requireListedDomain)
  ) {
    return 'ready'
  }
  if (!isAmbiguousHostDomainCandidate(query, options.requireListedDomain)) {
    return 'ready'
  }
  if (parserStatus === 'failed' && Date.now() - parserFailedAt < PARSER_RETRY_COOLDOWN_MS) {
    return 'failed'
  }
  void ensureListedDomainParserLoaded()
  return 'loading'
}

/** True when `query` needs the lazy ICANN suffix parser before host vs. file classification can settle. */
export function isHostClassificationPending(
  query: string,
  options: HostUrlClassificationOptions = {}
): boolean {
  return getHostClassificationReadiness(query, options) === 'loading'
}

export function classifyExplicitUrl(
  query: string,
  t?: Translate
): ExplicitUrlClassification | null {
  if (HTTP_SCHEME_PATTERN.test(query)) {
    return parseHttpUrl(query, t)
  }
  if (FILE_SCHEME_PATTERN.test(query)) {
    const localFile = parseLocalFileUrl(query)
    return localFile ? { kind: 'file-url', ...localFile } : invalidUrl(t)
  }
  if (SCHEME_WITH_SLASHES_PATTERN.test(query)) {
    return invalidUrl(t)
  }
  if (classifySchemeLessLocalDevAddress(query, true)) {
    return null
  }
  if (needsListedDomainLookup(query)) {
    return null
  }
  if (splitHostCandidate(query)) {
    return null
  }
  if (hasSourceExtensionBeforeColon(query)) {
    return null
  }
  if (!SCHEME_PREFIX_PATTERN.test(query)) {
    return null
  }
  if (/\s/.test(query)) {
    return null
  }
  return invalidUrl(t)
}

export function classifyHostUrl(
  query: string,
  options: HostUrlClassificationOptions = {},
  t?: Translate
): HostUrlClassification | null {
  const localDevUrl = classifySchemeLessLocalDevAddress(query, !options.requireListedDomain)
  if (localDevUrl) {
    return { kind: 'host-url', url: localDevUrl.href }
  }
  const candidate = splitHostCandidate(query, options.requireListedDomain)
  if (!candidate) {
    return BRACKETED_IPV6_ATTEMPT_PATTERN.test(query) ? invalidUrl(t) : null
  }
  if (candidate.port !== null && !/^\d+$/.test(candidate.port)) {
    // Non-numeric ports may be tags such as docker.io:latest; allow file/search fallbacks instead of blocking the query.
    return null
  }
  try {
    const url = new URL(`https://${query}`)
    return url.hostname ? { kind: 'host-url', url: url.href } : invalidUrl(t)
  } catch {
    return invalidUrl(t)
  }
}
