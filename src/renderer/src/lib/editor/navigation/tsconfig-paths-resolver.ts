import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { createTimedLruCache } from './definition-candidate-ranking'
import {
  buildEcmascriptCandidatesForBase,
  buildEcmascriptIndexCandidates,
  joinWorktreePath,
  listAncestorDirectories,
  normalizePosixUnderRoot
} from './import-candidate-paths'
import {
  joinBaseAndTarget,
  resolveTsconfigBaseUrl,
  expandTsconfigRuleTarget
} from './tsconfig-config-dir'

export type TsconfigPathRule = {
  prefix: string
  suffix: string
  hasWildcard: boolean
  targets: readonly string[]
  /** Worktree-relative base dir against which `targets` are resolved (supports merged refs/extends). */
  baseUrl: string
  /** Worktree-relative directory that TypeScript 5.5 `${configDir}` expands to for this rule. */
  configDir: string
  /** The rule comes from the only `paths` object TypeScript applies, so no broader pattern is tried. */
  isExclusive: boolean
}

export type TsconfigPathsConfig = {
  baseUrl: string
  hasExplicitBaseUrl?: boolean
  rules: readonly TsconfigPathRule[]
}

type PathsExist = (
  filePaths: string[],
  options?: { codedAbsenceOnly?: boolean }
) => Promise<boolean[]>
type ReadFile = (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>

type ParsedTsconfig = {
  config: TsconfigPathsConfig
  extendsPaths: readonly string[]
  referencePaths: readonly string[]
  /** This file declares `paths` and alone decides what they mean. */
  ownsPaths: boolean
}

const EMPTY_CONFIG: TsconfigPathsConfig = { baseUrl: '', rules: [] }
const CACHE_MAX_WORKTREES = 32
const CACHE_MAX_DIRECTORIES = 128
const CONFIG_NAMES = ['tsconfig.json', 'jsconfig.json']
const CACHE_TTL_MS = 30_000
const MAX_TSCONFIG_BYTES = 256 * 1024
const MAX_REFERENCE_CONFIGS = 6
const MAX_RULES = 128
const MAX_RULE_TARGETS = 8
const MAX_ALIAS_CANDIDATES = 64

const configCache = createTimedLruCache<TsconfigPathsConfig>(CACHE_MAX_WORKTREES, CACHE_TTL_MS)
// The nearest nested config's `paths`, by the directory of the importing file; null when the root decides.
const nearestPathsCache = createTimedLruCache<TsconfigPathsConfig | null>(
  CACHE_MAX_DIRECTORIES,
  CACHE_TTL_MS
)
const inFlightLoads = new Map<string, Promise<TsconfigPathsConfig>>()

export function clearTsconfigPathsCache(): void {
  configCache.clear()
  nearestPathsCache.clear()
  inFlightLoads.clear()
}

/** Parses `compilerOptions.baseUrl` and `compilerOptions.paths` from JSONC text. */
export function parseTsconfigPathsJson(
  jsonText: string,
  configDirRel = '',
  templateConfigDirRel = configDirRel
): ParsedTsconfig {
  const errors: ParseError[] = []
  const raw: unknown = parseJsonc(withoutByteOrderMark(jsonText), errors, {
    allowTrailingComma: true
  })
  if (errors.length > 0 || typeof raw !== 'object' || raw === null) {
    return { config: EMPTY_CONFIG, extendsPaths: [], referencePaths: [], ownsPaths: false }
  }

  const rawExtends: unknown = Reflect.get(raw, 'extends')
  const extendsItems = Array.isArray(rawExtends)
    ? rawExtends
    : typeof rawExtends === 'string'
      ? [rawExtends]
      : []
  const extendsPaths = extendsItems
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.replace(/\\/g, '/'))
    .filter((slashed) => slashed.startsWith('./') || slashed.startsWith('../'))

  const rawRefs: unknown = Reflect.get(raw, 'references')
  const referencePaths = Array.isArray(rawRefs)
    ? rawRefs
        .map((ref) => (typeof ref === 'object' && ref !== null ? Reflect.get(ref, 'path') : null))
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .slice(0, MAX_REFERENCE_CONFIGS)
        .map((rawPath) => {
          const clean = rawPath.trim().replace(/\\/g, '/')
          return clean.endsWith('.json') ? clean : `${clean.replace(/\/+$/, '')}/tsconfig.json`
        })
    : []

  const compilerOptions: unknown = Reflect.get(raw, 'compilerOptions')
  if (typeof compilerOptions !== 'object' || compilerOptions === null) {
    return { config: EMPTY_CONFIG, extendsPaths, referencePaths, ownsPaths: false }
  }

  const rawBaseUrl = Reflect.get(compilerOptions, 'baseUrl')
  const hasExplicitBaseUrl = typeof rawBaseUrl === 'string' && rawBaseUrl.trim().length > 0
  let baseUrl = configDirRel
  if (hasExplicitBaseUrl) {
    const normalized = resolveTsconfigBaseUrl(rawBaseUrl, configDirRel, templateConfigDirRel)
    if (normalized === null) {
      return { config: EMPTY_CONFIG, extendsPaths, referencePaths, ownsPaths: false }
    }
    baseUrl = normalized
  }

  const rawPaths: unknown = Reflect.get(compilerOptions, 'paths')
  const rules: TsconfigPathRule[] = []
  if (typeof rawPaths === 'object' && rawPaths !== null) {
    for (const [pattern, targetList] of Object.entries(rawPaths)) {
      if (rules.length >= MAX_RULES || !Array.isArray(targetList)) {
        continue
      }
      const targets = targetList
        .filter((item): item is string => typeof item === 'string')
        .slice(0, MAX_RULE_TARGETS)
      if (targets.length === 0) {
        continue
      }
      const resolution = { targets, baseUrl, configDir: templateConfigDirRel, isExclusive: true }
      const starIdx = pattern.indexOf('*')
      if (starIdx === -1) {
        rules.push({
          prefix: pattern,
          suffix: '',
          hasWildcard: false,
          ...resolution
        })
      } else if (!pattern.includes('*', starIdx + 1)) {
        rules.push({
          prefix: pattern.slice(0, starIdx),
          suffix: pattern.slice(starIdx + 1),
          hasWildcard: true,
          ...resolution
        })
      }
    }
  }

  sortTsconfigRules(rules)
  const hasOwnBase =
    rawBaseUrl === undefined
      ? rawExtends === undefined
      : hasExplicitBaseUrl && !isAbsoluteConfigPath(rawBaseUrl)
  const ownsPaths =
    hasOwnBase && rawRefs === undefined && rules.length > 0 && isFullyParsedPaths(rawPaths, rules)
  return {
    config: { baseUrl, hasExplicitBaseUrl, rules },
    extendsPaths,
    referencePaths,
    ownsPaths
  }
}

function isAbsoluteConfigPath(path: string): boolean {
  return /^(?:[\\/]|[a-z]:)/i.test(path)
}

function isFullyParsedPaths(rawPaths: unknown, rules: readonly TsconfigPathRule[]): boolean {
  const targetLists = Object.values(rawPaths ?? {})
  return (
    targetLists.length === rules.length &&
    targetLists.every(
      (targets: unknown[]) =>
        targets.length <= MAX_RULE_TARGETS &&
        targets.every((target) => typeof target === 'string' && !isAbsoluteConfigPath(target))
    )
  )
}

function sortTsconfigRules(rules: TsconfigPathRule[]): void {
  // TypeScript matches longest literal prefix first, with exact matches before wildcards.
  rules.sort((a, b) =>
    a.hasWildcard !== b.hasWildcard ? (a.hasWildcard ? 1 : -1) : b.prefix.length - a.prefix.length
  )
}

function mergeTsconfigConfigs(
  primary: TsconfigPathsConfig,
  secondary: readonly TsconfigPathsConfig[]
): TsconfigPathsConfig {
  const mergedRules: TsconfigPathRule[] = [...primary.rules]
  const ruleKey = (rule: TsconfigPathRule): string =>
    `${rule.prefix}*${rule.suffix}:${rule.hasWildcard}`
  const seenPattern = new Set(primary.rules.map(ruleKey))
  let { baseUrl, hasExplicitBaseUrl } = primary

  for (const extra of secondary) {
    if (!hasExplicitBaseUrl && extra.hasExplicitBaseUrl) {
      baseUrl = extra.baseUrl
      hasExplicitBaseUrl = true
    }
    for (const rule of extra.rules) {
      if (mergedRules.length >= MAX_RULES) {
        break
      }
      const key = ruleKey(rule)
      if (!seenPattern.has(key)) {
        seenPattern.add(key)
        mergedRules.push(rule)
      }
    }
  }
  sortTsconfigRules(mergedRules)
  return { baseUrl, hasExplicitBaseUrl, rules: mergedRules }
}

/** Resolves a non-relative specifier against parsed `tsconfig.json` `paths` + `baseUrl`. */
export function buildTsconfigAliasCandidates(
  specifier: string,
  config: TsconfigPathsConfig
): string[] {
  if (
    !specifier ||
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.includes('\0')
  ) {
    return []
  }
  const targets = new Set<string>()

  let matchedRule = false
  for (const rule of config.rules) {
    const matches = rule.hasWildcard
      ? specifier.length >= rule.prefix.length + rule.suffix.length &&
        specifier.startsWith(rule.prefix) &&
        specifier.endsWith(rule.suffix)
      : specifier === rule.prefix
    if (!matches) {
      continue
    }
    matchedRule = true
    const capture = rule.hasWildcard
      ? specifier.slice(rule.prefix.length, specifier.length - rule.suffix.length)
      : undefined
    for (const target of rule.targets) {
      const expanded = expandTsconfigRuleTarget(rule.baseUrl, rule.configDir, target, capture)
      if (expanded !== null) {
        targets.add(expanded)
      }
    }
    if (rule.isExclusive) {
      break
    }
  }

  if (!matchedRule && config.hasExplicitBaseUrl) {
    targets.add(joinBaseAndTarget(config.baseUrl, specifier))
  }
  const candidates: string[] = []
  const seen = new Set<string>()
  for (const target of targets) {
    const base = normalizePosixUnderRoot(target, { allowRoot: true })
    if (base === null) {
      continue
    }
    const paths =
      base === '' || /[\\/]$/.test(target)
        ? buildEcmascriptIndexCandidates(base)
        : buildEcmascriptCandidatesForBase(base)
    for (const candidate of paths) {
      if (!seen.has(candidate)) {
        seen.add(candidate)
        candidates.push(candidate)
        if (candidates.length >= MAX_ALIAS_CANDIDATES) {
          return candidates
        }
      }
    }
  }
  return candidates
}

/** The `paths` of the nearest config below the root, when that file alone defines them; else null. */
async function loadNearestTsconfigPaths(
  worktreePath: string,
  currentRelativePath: string,
  pathsExist: PathsExist,
  readFile: ReadFile,
  cacheScopeKey: string
): Promise<TsconfigPathsConfig | null> {
  // A backslash is part of a file name on POSIX, but the shared path helpers split at it.
  if (currentRelativePath.includes('\\') && !isWindowsAbsolutePathLike(worktreePath)) {
    return null
  }
  const dirs = listAncestorDirectories(currentRelativePath).filter(Boolean)
  if (dirs.length === 0) {
    return null
  }
  const key = `${cacheScopeKey}\0${worktreePath}\0${dirs[0]}`
  const cached = nearestPathsCache.get(key)
  if (cached !== undefined) {
    return cached
  }
  const files = dirs.flatMap((dir) => CONFIG_NAMES.map((name) => ({ dir, name })))
  const filePaths = files.map(({ dir, name }) => joinWorktreePath(worktreePath, `${dir}/${name}`))
  const flags = await pathsExist(filePaths, { codedAbsenceOnly: true }).catch(() => [])
  if (flags.length !== filePaths.length) {
    // A transient stat failure must not be cached as "no nested config".
    return null
  }
  const index = flags.findIndex(Boolean)
  const data = index === -1 ? null : await readFile(filePaths[index]).catch(() => null)
  const parsed =
    data && !data.isBinary && data.content.length <= MAX_TSCONFIG_BYTES
      ? parseTsconfigPathsJson(data.content, files[index].dir)
      : null
  const config = parsed?.ownsPaths ? parsed.config : null
  nearestPathsCache.set(key, config)
  return config
}

/** Finds an alias target through the nearest config that defines its own `paths`, then through the root's. */
export async function resolveTsconfigAliasTarget<T>(
  specifier: string,
  file: { worktreePath: string; relativePath: string; cacheScopeKey: string },
  pathsExist: PathsExist,
  readFile: ReadFile,
  findExisting: (relCandidates: string[]) => Promise<T | null>,
  signal?: AbortSignal
): Promise<T | null> {
  const { worktreePath, relativePath, cacheScopeKey } = file
  const nearest = await loadNearestTsconfigPaths(
    worktreePath,
    relativePath,
    pathsExist,
    readFile,
    cacheScopeKey
  )
  if (nearest && !signal?.aborted) {
    const target = await findExisting(buildTsconfigAliasCandidates(specifier, nearest))
    if (target) {
      return target
    }
  }
  if (signal?.aborted) {
    return null
  }
  const root = await loadWorktreeTsconfigPaths(worktreePath, readFile, cacheScopeKey)
  return signal?.aborted ? null : findExisting(buildTsconfigAliasCandidates(specifier, root))
}

/** Loads & caches `tsconfig.json` / `jsconfig.json` paths (merging 1-level `extends` and `references`). */
async function loadWorktreeTsconfigPaths(
  worktreePath: string,
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>,
  cacheScopeKey = 'local'
): Promise<TsconfigPathsConfig> {
  const key = `${cacheScopeKey}\0${worktreePath}`
  const cached = configCache.get(key)
  if (cached) {
    return cached
  }
  const existingFlight = inFlightLoads.get(key)
  if (existingFlight) {
    return existingFlight
  }
  const promise = loadTsconfigUncached(worktreePath, readFile)
    .then(({ config, cacheable }) => {
      if (cacheable) {
        configCache.set(key, config)
      }
      return config
    })
    .finally(() => inFlightLoads.delete(key))
  inFlightLoads.set(key, promise)
  return promise
}

async function loadTsconfigUncached(
  worktreePath: string,
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>
): Promise<{ config: TsconfigPathsConfig; cacheable: boolean }> {
  const readSubConfig = async (
    relCandidate: string,
    templateConfigDirRel?: string
  ): Promise<TsconfigPathsConfig | null> => {
    const parentRel = normalizePosixUnderRoot(
      relCandidate.endsWith('.json') ? relCandidate : `${relCandidate}.json`
    )
    if (!parentRel) {
      return null
    }
    const data = await readFile(joinWorktreePath(worktreePath, parentRel)).catch(() => null)
    if (!data || data.isBinary || data.content.length > MAX_TSCONFIG_BYTES) {
      return null
    }
    const parentDir = parentRel.includes('/') ? parentRel.slice(0, parentRel.lastIndexOf('/')) : ''
    return parseTsconfigPathsJson(data.content, parentDir, templateConfigDirRel ?? parentDir).config
  }

  let sawTransportError = false
  for (const name of CONFIG_NAMES) {
    let fileData: { content: string; isBinary?: boolean } | null = null
    try {
      fileData = await readFile(joinWorktreePath(worktreePath, name))
    } catch {
      sawTransportError = true
      continue
    }
    if (!fileData || fileData.isBinary || fileData.content.length > MAX_TSCONFIG_BYTES) {
      continue
    }
    const parsed = parseTsconfigPathsJson(fileData.content, '')
    if (parsed.extendsPaths.length === 0 && parsed.referencePaths.length === 0) {
      return { config: parsed.config, cacheable: true }
    }
    const subConfigs = (
      await Promise.all([
        ...parsed.extendsPaths.map((p) => readSubConfig(p, '')),
        ...parsed.referencePaths.map((p) => readSubConfig(p))
      ])
    ).filter((c): c is TsconfigPathsConfig => c !== null)
    const merged = mergeTsconfigConfigs(parsed.config, subConfigs)
    const rootRules = parsed.config.rules
    // With `references`, the project that owns the importing file is unknown.
    const rules = merged.rules.map((rule) => ({
      ...rule,
      isExclusive:
        parsed.referencePaths.length === 0 &&
        (rootRules.length > 0 ? rootRules.includes(rule) : parsed.extendsPaths.length === 1)
    }))
    return { config: { ...merged, rules }, cacheable: true }
  }

  return { config: EMPTY_CONFIG, cacheable: !sawTransportError }
}
