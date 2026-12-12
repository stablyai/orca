import { createTimedLruCache } from './definition-candidate-ranking'
import {
  buildEcmascriptCandidatesForBase,
  joinWorktreePath,
  normalizePosixUnderRoot
} from './import-candidate-paths'

export type PackageSubpathRule = {
  prefix: string
  suffix: string
  hasWildcard: boolean
  targets: readonly string[]
}
export type PackageSubpathConfig = { pkgDirRel: string; rules: readonly PackageSubpathRule[] }
export type PackageSubpathMatchResult = { matched: boolean; candidates: string[] }

const MAX_PACKAGE_JSON_BYTES = 256 * 1024
const MAX_ANCESTOR_DEPTH = 64
const MAX_RULES = 128
const MAX_TARGETS_PER_RULE = 16
const MAX_TARGET_LENGTH = 512
const MAX_WILDCARDS_PER_TARGET = 8
const MAX_CONDITION_DEPTH = 6
const MAX_CANDIDATES = 64
const CACHE_TTL_MS = 30_000
const DIR_INDEX_SUFFIXES = ['/index.ts', '/index.tsx', '/index.js', '/index.jsx', '/index.d.ts']
const ACTIVE_CONDITIONS = new Set(['types', 'import', 'browser', 'node', 'require', 'default'])
const ENCODED_SEP_RE = /%(?:2f|5c)/i
const DOT_SEGMENT_RE = /^(?:\.|%2e){1,2}$/i
const NO_MATCH: PackageSubpathMatchResult = { matched: false, candidates: [] }

const pkgCache = createTimedLruCache<PackageSubpathConfig | null>(64, CACHE_TTL_MS)
const dirPkgCache = createTimedLruCache<string | null>(128, CACHE_TTL_MS)
const inFlightReads = new Map<string, Promise<PackageSubpathConfig | null>>()
let cacheEpoch = 0

export function clearPackageSubpathImportsCache(): void {
  cacheEpoch += 1
  pkgCache.clear()
  dirPkgCache.clear()
  inFlightReads.clear()
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidSubpathKey(key: string): boolean {
  return key.startsWith('#') && key !== '#' && !key.startsWith('#/')
}

function hasForbiddenSegments(text: string): boolean {
  return (
    text.includes('\0') ||
    text.includes('\\') ||
    ENCODED_SEP_RE.test(text) ||
    text.split('/').some((seg) => DOT_SEGMENT_RE.test(seg))
  )
}

function isSafeLocalTarget(target: string): boolean {
  return (
    target.length <= MAX_TARGET_LENGTH &&
    target.startsWith('./') &&
    target.split('*').length - 1 <= MAX_WILDCARDS_PER_TARGET &&
    !hasForbiddenSegments(target.slice(2))
  )
}

/** Collects `./` targets in Node condition order; stops array fallbacks on `null` and ignores keys after `default`. */
function collectLocalTargets(value: unknown, out: string[], depth = 0): boolean {
  if (value === null) {
    return true
  }
  if (depth > MAX_CONDITION_DEPTH || out.length >= MAX_TARGETS_PER_RULE) {
    return false
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (isSafeLocalTarget(trimmed) && !out.includes(trimmed)) {
      out.push(trimmed)
    }
    return false
  }
  if (Array.isArray(value)) {
    const startLen = out.length
    for (const item of value) {
      if (out.length >= MAX_TARGETS_PER_RULE) {
        break
      }
      if (collectLocalTargets(item, out, depth + 1)) {
        return out.length === startLen
      }
    }
    return value.length === 0
  }
  if (isPlainRecord(value)) {
    const startLen = out.length
    for (const [key, child] of Object.entries(value)) {
      if (out.length >= MAX_TARGETS_PER_RULE) {
        break
      }
      if (!ACTIVE_CONDITIONS.has(key)) {
        continue
      }
      const excluded = collectLocalTargets(child, out, depth + 1)
      if (key === 'default') {
        return excluded && out.length === startLen
      }
      if (excluded && (key === 'import' || key === 'types') && out.length === startLen) {
        return true
      }
    }
  }
  return false
}

/** Parses Node.js `package.json` `"imports"` subpath rules (`#...`) scoped to `pkgDirRel`. */
export function parsePackageSubpathImportsJson(
  jsonText: string,
  pkgDirRel = ''
): PackageSubpathConfig {
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    return { pkgDirRel, rules: [] }
  }
  if (
    !isPlainRecord(parsed) ||
    !Object.hasOwn(parsed, 'imports') ||
    !isPlainRecord(parsed.imports)
  ) {
    return { pkgDirRel, rules: [] }
  }
  const rules: PackageSubpathRule[] = []
  for (const [pattern, rawTarget] of Object.entries(parsed.imports)) {
    if (rules.length >= MAX_RULES || !isValidSubpathKey(pattern)) {
      continue
    }
    const starIdx = pattern.indexOf('*')
    if (starIdx !== -1 && pattern.includes('*', starIdx + 1)) {
      continue
    }
    const isTrailingSlash = starIdx === -1 && pattern.endsWith('/')
    const collected: string[] = []
    collectLocalTargets(rawTarget, collected)
    const targets = isTrailingSlash
      ? collected.filter((t) => t.endsWith('/')).map((t) => `${t}*`)
      : collected
    // Keep empty-target rules (`null` exclusions / external deps) so they shadow broader `#*` wildcards.
    rules.push(
      starIdx === -1
        ? { prefix: pattern, suffix: '', hasWildcard: isTrailingSlash, targets }
        : {
            prefix: pattern.slice(0, starIdx),
            suffix: pattern.slice(starIdx + 1),
            hasWildcard: true,
            targets
          }
    )
  }
  rules.sort((a, b) =>
    a.hasWildcard !== b.hasWildcard
      ? a.hasWildcard
        ? 1
        : -1
      : b.prefix.length - a.prefix.length || b.suffix.length - a.suffix.length
  )
  return { pkgDirRel, rules }
}

/** Resolves `#...` against parsed `package.json` `"imports"`, reporting whether a rule matched (including exclusions). */
export function resolvePackageSubpathCandidates(
  specifier: string,
  config: PackageSubpathConfig
): PackageSubpathMatchResult {
  if (!isValidSubpathKey(specifier)) {
    return NO_MATCH
  }
  if (hasForbiddenSegments(specifier)) {
    return { matched: true, candidates: [] }
  }
  const cleanPkgDir =
    config.pkgDirRel === '' ? '' : normalizePosixUnderRoot(config.pkgDirRel, { allowRoot: true })
  if (cleanPkgDir === null) {
    return NO_MATCH
  }

  let matchedRule: PackageSubpathRule | null = null
  let capture = ''
  for (const rule of config.rules) {
    if (!rule.hasWildcard && specifier === rule.prefix) {
      matchedRule = rule
      break
    }
    if (
      rule.hasWildcard &&
      specifier.length >= rule.prefix.length + rule.suffix.length &&
      specifier.startsWith(rule.prefix) &&
      specifier.endsWith(rule.suffix)
    ) {
      matchedRule = rule
      capture = specifier.slice(
        rule.prefix.length,
        rule.suffix.length ? specifier.length - rule.suffix.length : specifier.length
      )
      break
    }
  }
  if (!matchedRule) {
    return NO_MATCH
  }
  if (matchedRule.targets.length === 0) {
    return { matched: true, candidates: [] }
  }

  const candidates: string[] = []
  const seen = new Set<string>()
  for (const target of matchedRule.targets) {
    const substituted = matchedRule.hasWildcard ? target.replaceAll('*', () => capture) : target
    const relInsidePkg = normalizePosixUnderRoot(substituted)
    const normalized = relInsidePkg
      ? normalizePosixUnderRoot(cleanPkgDir ? `${cleanPkgDir}/${relInsidePkg}` : relInsidePkg)
      : null
    if (!normalized) {
      continue
    }
    const expanded = substituted.endsWith('/')
      ? DIR_INDEX_SUFFIXES.map((s) => `${normalized}${s}`)
      : buildEcmascriptCandidatesForBase(normalized)
    for (const candidate of expanded) {
      if (!seen.has(candidate)) {
        seen.add(candidate)
        candidates.push(candidate)
        if (candidates.length >= MAX_CANDIDATES) {
          return { matched: true, candidates }
        }
      }
    }
  }
  return { matched: true, candidates }
}

export function buildPackageSubpathCandidates(
  specifier: string,
  config: PackageSubpathConfig
): string[] {
  return resolvePackageSubpathCandidates(specifier, config).candidates
}

/** Finds and caches the nearest ancestor `package.json` `"imports"` for `currentRelativePath`. */
export async function loadNearestPackageSubpathImports(
  worktreePath: string,
  currentRelativePath: string,
  pathsExist: (filePaths: string[]) => Promise<boolean[]>,
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>,
  cacheScopeKey = 'local'
): Promise<PackageSubpathConfig | null> {
  const epoch = cacheEpoch
  const norm = normalizePosixUnderRoot(currentRelativePath)
  const parts = norm ? norm.split('/').slice(0, -1) : []
  const dirCacheKey = `${cacheScopeKey}\0${worktreePath}\0${parts.join('/')}`

  let pkgDirRel = dirPkgCache.get(dirCacheKey)
  if (pkgDirRel === undefined) {
    const dirs: string[] = []
    for (let d = parts.length; d >= 0 && dirs.length < MAX_ANCESTOR_DEPTH; d -= 1) {
      dirs.push(parts.slice(0, d).join('/'))
    }
    if (!dirs.includes('')) {
      dirs.push('')
    }
    const flags = await pathsExist(
      dirs.map((dir) =>
        joinWorktreePath(worktreePath, dir ? `${dir}/package.json` : 'package.json')
      )
    ).catch(() => [])
    const hitIndex = flags.findIndex(Boolean)
    pkgDirRel = hitIndex !== -1 && hitIndex < dirs.length ? dirs[hitIndex] : null
    if (epoch === cacheEpoch) {
      dirPkgCache.set(dirCacheKey, pkgDirRel)
    }
  }
  if (pkgDirRel === null) {
    return null
  }
  const cacheKey = `${cacheScopeKey}\0${worktreePath}\0${pkgDirRel}`
  const cached = pkgCache.get(cacheKey)
  if (cached !== undefined) {
    return cached
  }
  const existing = inFlightReads.get(cacheKey)
  if (existing) {
    return existing
  }
  const pkgAbsPath = joinWorktreePath(
    worktreePath,
    pkgDirRel ? `${pkgDirRel}/package.json` : 'package.json'
  )
  const promise = Promise.resolve()
    .then(() => readFile(pkgAbsPath))
    .then((data) => {
      const config =
        data && !data.isBinary && data.content.length <= MAX_PACKAGE_JSON_BYTES
          ? parsePackageSubpathImportsJson(data.content, pkgDirRel)
          : null
      if (epoch === cacheEpoch) {
        pkgCache.set(cacheKey, config)
      }
      return config
    })
    .catch(() => null)
    .finally(() => {
      if (inFlightReads.get(cacheKey) === promise) {
        inFlightReads.delete(cacheKey)
      }
    })
  inFlightReads.set(cacheKey, promise)
  return promise
}
