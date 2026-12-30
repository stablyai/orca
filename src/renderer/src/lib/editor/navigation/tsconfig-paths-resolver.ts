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
  /** Even `null` or an unusable `baseUrl` replaces an inherited one, as an empty `paths` map does. */
  declaresBaseUrl?: boolean
  declaresPaths?: boolean
  rules: readonly TsconfigPathRule[]
}

type PathsExist = (
  filePaths: string[],
  options?: { codedAbsenceOnly?: boolean }
) => Promise<boolean[]>

type ParsedTsconfig = {
  config: TsconfigPathsConfig
  extendsPaths: readonly string[]
  referencePaths: readonly string[]
  /** False when TypeScript would apply options that this parser cannot. */
  isUnderstood: boolean
}

type LoadedTsconfig = {
  config: TsconfigPathsConfig
  /** Every file it extends or references was read and understood. */
  isComplete: boolean
}

const EMPTY_CONFIG: TsconfigPathsConfig = { baseUrl: '', rules: [] }
const CACHE_MAX_CONFIGS = 64
const CACHE_MAX_DIRECTORIES = 128
const CACHE_TTL_MS = 30_000
const MAX_TSCONFIG_BYTES = 256 * 1024
const MAX_REFERENCE_CONFIGS = 6
const MAX_RULES = 128
const MAX_ALIAS_CANDIDATES = 64
const CONFIG_NAMES = ['tsconfig.json', 'jsconfig.json']

const configCache = createTimedLruCache<LoadedTsconfig>(CACHE_MAX_CONFIGS, CACHE_TTL_MS)
// The nearest config file below the root, by the directory of the importing file.
const nestedConfigCache = createTimedLruCache<string | null>(CACHE_MAX_DIRECTORIES, CACHE_TTL_MS)
const inFlightLoads = new Map<string, Promise<LoadedTsconfig>>()

export function clearTsconfigPathsCache(): void {
  configCache.clear()
  nestedConfigCache.clear()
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
    return { config: EMPTY_CONFIG, extendsPaths: [], referencePaths: [], isUnderstood: false }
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
    return { config: EMPTY_CONFIG, extendsPaths, referencePaths, isUnderstood: true }
  }

  const rawBaseUrl = Reflect.get(compilerOptions, 'baseUrl')
  const hasExplicitBaseUrl = typeof rawBaseUrl === 'string'
  let baseUrl = configDirRel
  if (hasExplicitBaseUrl) {
    const normalized = resolveTsconfigBaseUrl(rawBaseUrl || '.', configDirRel, templateConfigDirRel)
    if (normalized === null) {
      return {
        config: { ...EMPTY_CONFIG, declaresBaseUrl: true },
        extendsPaths,
        referencePaths,
        isUnderstood: false
      }
    }
    baseUrl = normalized
  }

  const rawPaths: unknown = Reflect.get(compilerOptions, 'paths')
  const isTruncated =
    (Array.isArray(rawRefs) && rawRefs.length > MAX_REFERENCE_CONFIGS) ||
    Object.keys(rawPaths ?? {}).length > MAX_RULES
  const rules: TsconfigPathRule[] = []
  if (typeof rawPaths === 'object' && rawPaths !== null) {
    for (const [pattern, targetList] of Object.entries(rawPaths)) {
      if (rules.length >= MAX_RULES || !Array.isArray(targetList)) {
        continue
      }
      const targets = targetList
        .filter((item): item is string => typeof item === 'string')
        .slice(0, 8)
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
  return {
    config: {
      baseUrl,
      hasExplicitBaseUrl,
      declaresBaseUrl: rawBaseUrl !== undefined,
      declaresPaths: rawPaths !== undefined,
      rules
    },
    extendsPaths,
    referencePaths,
    isUnderstood: rawBaseUrl !== null && !isTruncated
  }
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

/** Like TypeScript, takes `baseUrl` and the whole `paths` map each from the config itself, else the last one it extends. */
function inheritTsconfigOptions(
  config: TsconfigPathsConfig,
  extended: readonly TsconfigPathsConfig[]
): TsconfigPathsConfig {
  const byPriority = [config, ...extended.toReversed()]
  const base = byPriority.find((candidate) => candidate.declaresBaseUrl)
  const rules = byPriority.find((candidate) => candidate.declaresPaths)?.rules ?? []
  return base?.hasExplicitBaseUrl
    ? { ...base, rules: rules.map((rule) => ({ ...rule, baseUrl: base.baseUrl })) }
    : { ...config, rules }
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

/** The nearest config file below the root that covers `currentRelativePath`; null when only the root can. */
async function findNestedConfig(
  worktreePath: string,
  currentRelativePath: string,
  pathsExist: PathsExist,
  cacheScopeKey: string
): Promise<string | null> {
  // A backslash is part of a file name on POSIX, but the shared path helpers split at it.
  if (currentRelativePath.includes('\\') && !isWindowsAbsolutePathLike(worktreePath)) {
    return null
  }
  const dirs = listAncestorDirectories(currentRelativePath).filter(Boolean)
  if (dirs.length === 0) {
    return null
  }
  const key = `${cacheScopeKey}\0${worktreePath}\0${dirs[0]}`
  const cached = nestedConfigCache.get(key)
  if (cached !== undefined) {
    return cached
  }
  const configs = dirs.flatMap((dir) => CONFIG_NAMES.map((name) => `${dir}/${name}`))
  const flags = await pathsExist(
    configs.map((config) => joinWorktreePath(worktreePath, config)),
    { codedAbsenceOnly: true }
  ).catch(() => [])
  if (flags.length !== configs.length) {
    // A transient stat failure must not be cached as "no nested config".
    return null
  }
  const found = configs[flags.findIndex(Boolean)] ?? null
  nestedConfigCache.set(key, found)
  return found
}

/**
 * Finds an alias target through the config nearest to the importing file, then through the root's.
 * The nearest config counts only when it was read completely: a partial one can name the wrong file.
 */
export async function resolveTsconfigAliasTarget<T>(
  specifier: string,
  file: { worktreePath: string; relativePath: string; cacheScopeKey: string },
  pathsExist: PathsExist,
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>,
  findExisting: (relCandidates: string[]) => Promise<T | null>,
  signal?: AbortSignal
): Promise<T | null> {
  const { worktreePath, relativePath, cacheScopeKey } = file
  const nested = await findNestedConfig(worktreePath, relativePath, pathsExist, cacheScopeKey)
  for (const configs of nested === null ? [CONFIG_NAMES] : [[nested], CONFIG_NAMES]) {
    if (signal?.aborted) {
      return null
    }
    const loaded = await loadTsconfigPaths(configs, worktreePath, readFile, cacheScopeKey)
    if (signal?.aborted) {
      return null
    }
    if (configs !== CONFIG_NAMES && !loaded.isComplete) {
      continue
    }
    const target = await findExisting(buildTsconfigAliasCandidates(specifier, loaded.config))
    if (target) {
      return target
    }
  }
  return null
}

/** Loads & caches the paths of the first readable config in `configs` (merging 1-level `extends` and `references`). */
async function loadTsconfigPaths(
  configs: readonly string[],
  worktreePath: string,
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>,
  cacheScopeKey: string
): Promise<LoadedTsconfig> {
  const key = `${cacheScopeKey}\0${worktreePath}\0${configs[0]}`
  const cached = configCache.get(key)
  if (cached) {
    return cached
  }
  const existingFlight = inFlightLoads.get(key)
  if (existingFlight) {
    return existingFlight
  }
  const promise = loadTsconfigUncached(configs, worktreePath, readFile)
    .then(({ cacheable, ...loaded }) => {
      if (cacheable) {
        configCache.set(key, loaded)
      }
      return loaded
    })
    .finally(() => inFlightLoads.delete(key))
  inFlightLoads.set(key, promise)
  return promise
}

async function loadTsconfigUncached(
  configs: readonly string[],
  worktreePath: string,
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>
): Promise<LoadedTsconfig & { cacheable: boolean }> {
  const configDirRel = configs[0].slice(0, Math.max(configs[0].lastIndexOf('/'), 0))
  let isComplete = true
  let hasFailedRead = false
  const readSubConfig = async (
    relCandidate: string,
    templateConfigDirRel?: string
  ): Promise<TsconfigPathsConfig | null> => {
    const parentRel = normalizePosixUnderRoot(
      joinBaseAndTarget(
        configDirRel,
        relCandidate.endsWith('.json') ? relCandidate : `${relCandidate}.json`
      )
    )
    if (!parentRel) {
      isComplete = false
      return null
    }
    const data = await readFile(joinWorktreePath(worktreePath, parentRel)).catch(() => {
      hasFailedRead = true
      return null
    })
    if (!data || data.isBinary || data.content.length > MAX_TSCONFIG_BYTES) {
      isComplete = false
      return null
    }
    const parentDir = parentRel.includes('/') ? parentRel.slice(0, parentRel.lastIndexOf('/')) : ''
    const parsed = parseTsconfigPathsJson(
      data.content,
      parentDir,
      templateConfigDirRel ?? parentDir
    )
    // Only one level is read.
    if (!parsed.isUnderstood || parsed.extendsPaths.length > 0) {
      isComplete = false
    }
    return parsed.config
  }

  for (const name of configs) {
    let fileData: { content: string; isBinary?: boolean } | null = null
    try {
      fileData = await readFile(joinWorktreePath(worktreePath, name))
    } catch {
      hasFailedRead = true
      continue
    }
    if (!fileData || fileData.isBinary || fileData.content.length > MAX_TSCONFIG_BYTES) {
      continue
    }
    const parsed = parseTsconfigPathsJson(fileData.content, configDirRel)
    isComplete = parsed.isUnderstood
    if (parsed.extendsPaths.length === 0 && parsed.referencePaths.length === 0) {
      return { config: parsed.config, isComplete, cacheable: true }
    }
    hasFailedRead = false
    const loadAll = async (loads: Promise<TsconfigPathsConfig | null>[]) =>
      (await Promise.all(loads)).filter((c): c is TsconfigPathsConfig => c !== null)
    const [extended, referenced] = await Promise.all([
      loadAll(parsed.extendsPaths.map((p) => readSubConfig(p, configDirRel))),
      loadAll(parsed.referencePaths.map((p) => readSubConfig(p)))
    ])
    const own = inheritTsconfigOptions(parsed.config, extended)
    const merged = mergeTsconfigConfigs(own, referenced)
    // With `references`, the project that owns the importing file is unknown.
    const isExclusive = parsed.referencePaths.length === 0
    const rules = merged.rules.map((rule) => ({ ...rule, isExclusive }))
    return {
      config: { ...merged, rules },
      isComplete,
      cacheable: configs === CONFIG_NAMES || !hasFailedRead
    }
  }

  return { config: EMPTY_CONFIG, isComplete: false, cacheable: !hasFailedRead }
}
