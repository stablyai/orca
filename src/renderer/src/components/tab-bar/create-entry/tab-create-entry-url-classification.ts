import { useSyncExternalStore } from 'react'
import type { parse as ParseDomain } from 'tldts'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { classifySchemeLessLocalDevAddress } from '../../../../../shared/browser/navigation/browser-url'
import {
  IPV4_PATTERN,
  isPrivateIpv4
} from '../../../../../shared/browser/navigation/http-default-local-host'
import { parseLocalFileUrl } from '../../../../../shared/file-links/html-file-url'

// Real top-level domains (`bun.sh`, `docs.rs`) stay hosts, except `.md`, `.py` and `.java`.
const HOST_FILE_EXTENSIONS = new Set(
  `abap adoc apex astro bash bat bazel bzl cfg cjs clj cls cmake cmd conf config containerfile
    cpp cs cshtml csproj css csv cts cuh cxx dart diff dockerfile edn entitlements env erl ex
    excalidraw exs fs gemspec gjs go gql gradle graphql groovy gsh gts gvy hbs hcl hml hpp hrl hs
    htm html ini ipynb java jenkinsfile jl js json jsonc jsonl jsp jspf jsx just kt kts lean less
    liquid lock log lua make markdown md mdx mermaid mjs mmd mod mts nim nimble nims nix patch php
    plist podspec prisma proto pug py pyi qmd rb rmarkdown rmd rst sass sbt scala scss sln smk sol
    sql storyboard sum svelte svg svh swift tex tfvars toml trigger ts tsv tsx twig txt typ vb vh
    vue xcscheme xhtml xib xml xsd xsl yaml yml zig zsh`.split(/\s+/)
)

const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i
const HTTP_SCHEME_PATTERN = /^https?:\/\//i
const FILE_SCHEME_PATTERN = /^file:\/\//i
const BRACKETED_IPV6_ATTEMPT_PATTERN = /^\[[0-9a-f:]+\](?::[^/?#]*)?(?:[/?#].*)?$/i
const SCHEME_PREFIX_PATTERN = /^[a-z][a-z0-9+.-]*:/i
const SCHEME_WITH_SLASHES_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i

export type ExplicitUrlClassification =
  | { kind: 'blocked'; message: string }
  | { kind: 'explicit-url'; url: string }
  | { kind: 'file-url'; filePath: string; hash?: string }

export type HostUrlClassification =
  | { kind: 'blocked'; message: string }
  | { kind: 'host-url'; url: string }

export type HostUrlClassificationOptions = {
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

export type ListedDomainParserStatus = 'idle' | 'loading' | 'loaded' | 'failed'

const PARSER_RETRY_COOLDOWN_MS = 5_000

let parseDomainFn: typeof ParseDomain | null = null
let parseDomainLoadPromise: Promise<boolean> | null = null
let parserStatus: ListedDomainParserStatus = 'idle'
let parserFailedAt = 0
const parserReadyListeners = new Set<() => void>()

function notifyParserListeners(): void {
  for (const listener of parserReadyListeners) {
    listener()
  }
}

function subscribeListedDomainParser(listener: () => void): () => void {
  parserReadyListeners.add(listener)
  return () => parserReadyListeners.delete(listener)
}

function getListedDomainParserStatus(): ListedDomainParserStatus {
  return parserStatus
}

/** Synchronous check for whether the ICANN public-suffix parser has loaded. */
export function isListedDomainParserLoaded(): boolean {
  return parseDomainFn !== null
}

/** Triggers a re-render once the lazily loaded ICANN public-suffix parser resolves or fails. */
export function useListedDomainParserReady(): ListedDomainParserStatus {
  return useSyncExternalStore(
    subscribeListedDomainParser,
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
        notifyParserListeners()
        return true
      })
      .catch(() => {
        parseDomainLoadPromise = null
        parserFailedAt = Date.now()
        parserStatus = 'failed'
        notifyParserListeners()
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
    classifySchemeLessLocalDevAddress(query)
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
  if (classifySchemeLessLocalDevAddress(query)) {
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
  const candidate = splitHostCandidate(query, options.requireListedDomain)
  if (!candidate) {
    const localDevUrl = classifySchemeLessLocalDevAddress(query)
    if (localDevUrl?.hostname) {
      return { kind: 'host-url', url: localDevUrl.href }
    }
    return BRACKETED_IPV6_ATTEMPT_PATTERN.test(query) ? invalidUrl(t) : null
  }
  if (candidate.port !== null && !/^\d+$/.test(candidate.port)) {
    // Non-numeric ports may be tags such as docker.io:latest; allow file/search fallbacks instead of blocking the query.
    return null
  }
  try {
    const scheme =
      candidate.host.toLowerCase() === 'localhost' || isPrivateIpv4(candidate.host)
        ? 'http'
        : 'https'
    const url = new URL(`${scheme}://${query}`)
    return url.hostname ? { kind: 'host-url', url: url.href } : invalidUrl(t)
  } catch {
    return invalidUrl(t)
  }
}
