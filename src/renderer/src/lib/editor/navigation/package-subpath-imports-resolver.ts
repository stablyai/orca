import {
  collectRuleTargets,
  hasForbiddenSegments,
  type PackageSubpathMode
} from './package-subpath-targets'
import { createTimedLruCache } from './definition-candidate-ranking'
import {
  buildEcmascriptCandidatesForBase,
  joinWorktreePath,
  normalizePosixUnderRoot
} from './import-candidate-paths'
import { parseJsonWithoutByteOrderMark } from '../../../../../shared/text/byte-order-mark'
import { isPlainRecord } from '../../../../../shared/validation/plain-record'

export type PackageSubpathRule = {
  prefix: string
  suffix: string
  hasWildcard: boolean
  targets: readonly string[]
}
export type PackageSubpathConfig = { pkgDirRel: string; rules: readonly PackageSubpathRule[] }
export type PackageSubpathMatchResult = {
  matched: boolean
  /** Worktree-relative targets before extension expansion. */
  targetPaths: string[]
  candidates: string[]
}

const MAX_PACKAGE_JSON_BYTES = 256 * 1024
const MAX_ANCESTOR_DEPTH = 64
const MAX_RULES = 128
const MAX_CANDIDATES = 64
const CACHE_TTL_MS = 30_000
const DIR_INDEX_SUFFIXES = ['/index.ts', '/index.tsx', '/index.js', '/index.jsx', '/index.d.ts']
const NO_MATCH: PackageSubpathMatchResult = { matched: false, targetPaths: [], candidates: [] }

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

// Node 25.4 and 24.14 accept `#/` subpaths, so `"#/*": "./src/*"` stands in for an `@/*` alias.
function isValidSubpathKey(key: string): boolean {
  return key.startsWith('#') && key !== '#'
}

/** Parses Node.js `package.json` `"imports"` subpath rules (`#...`) scoped to `pkgDirRel`. */
export function parsePackageSubpathImportsJson(
  jsonText: string,
  pkgDirRel = '',
  mode: PackageSubpathMode = 'import'
): PackageSubpathConfig {
  let parsed: unknown
  try {
    parsed = parseJsonWithoutByteOrderMark(jsonText)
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
    const collected = collectRuleTargets(rawTarget, mode)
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
    return { matched: true, targetPaths: [], candidates: [] }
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

  const targetPaths: string[] = []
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
    targetPaths.push(substituted.endsWith('/') ? `${normalized}/index.js` : normalized)
    const expanded = substituted.endsWith('/')
      ? DIR_INDEX_SUFFIXES.map((s) => `${normalized}${s}`)
      : buildEcmascriptCandidatesForBase(normalized)
    for (const candidate of expanded) {
      if (!seen.has(candidate)) {
        seen.add(candidate)
        candidates.push(candidate)
        if (candidates.length >= MAX_CANDIDATES) {
          return { matched: true, targetPaths, candidates }
        }
      }
    }
  }
  return { matched: true, targetPaths, candidates }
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
  cacheScopeKey = 'local',
  mode: PackageSubpathMode = 'import'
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
    let flags: boolean[]
    try {
      flags = await pathsExist(
        dirs.map((dir) =>
          joinWorktreePath(worktreePath, dir ? `${dir}/package.json` : 'package.json')
        )
      )
    } catch {
      // A transient stat failure must not be cached as "no package.json".
      return null
    }
    const hitIndex = flags.findIndex(Boolean)
    pkgDirRel = hitIndex !== -1 && hitIndex < dirs.length ? dirs[hitIndex] : null
    if (epoch === cacheEpoch) {
      dirPkgCache.set(dirCacheKey, pkgDirRel)
    }
  }
  if (pkgDirRel === null) {
    return null
  }
  const cacheKey = `${cacheScopeKey}\0${worktreePath}\0${pkgDirRel}\0${mode}`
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
    .then(async () => {
      let data: { content: string; isBinary?: boolean } | null
      try {
        data = await readFile(pkgAbsPath)
      } catch {
        // A transient read failure must not be cached as "no #imports".
        return null
      }
      const config =
        data && !data.isBinary && data.content.length <= MAX_PACKAGE_JSON_BYTES
          ? parsePackageSubpathImportsJson(data.content, pkgDirRel, mode)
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
