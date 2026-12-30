import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { createTimedLruCache } from './definition-candidate-ranking'
import {
  buildEcmascriptCandidatesForBase,
  buildEcmascriptIndexCandidatesForBase,
  joinWorktreePath,
  normalizePosixUnderRoot
} from './import-candidate-paths'
import {
  joinBaseAndTarget,
  resolveTsconfigBaseUrl,
  resolveTsconfigRuleTarget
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

type ParsedTsconfig = {
  config: TsconfigPathsConfig
  extendsPaths: readonly string[]
  referencePaths: readonly string[]
}

const EMPTY_CONFIG: TsconfigPathsConfig = { baseUrl: '', rules: [] }
const CACHE_MAX_WORKTREES = 32
const CACHE_TTL_MS = 30_000
const MAX_TSCONFIG_BYTES = 256 * 1024
const MAX_REFERENCE_CONFIGS = 6
const MAX_RULES = 128
const MAX_ALIAS_CANDIDATES = 64

const configCache = createTimedLruCache<TsconfigPathsConfig>(CACHE_MAX_WORKTREES, CACHE_TTL_MS)
const inFlightLoads = new Map<string, Promise<TsconfigPathsConfig>>()

export function clearTsconfigPathsCache(): void {
  configCache.clear()
  inFlightLoads.clear()
}

/** Parses `compilerOptions.baseUrl` and `compilerOptions.paths` from JSONC text. */
export function parseTsconfigPathsJson(
  jsonText: string,
  configDirRel = '',
  templateConfigDirRel = configDirRel
): ParsedTsconfig {
  const errors: ParseError[] = []
  const raw: unknown = parseJsonc(jsonText, errors, { allowTrailingComma: true })
  if (errors.length > 0 || typeof raw !== 'object' || raw === null) {
    return { config: EMPTY_CONFIG, extendsPaths: [], referencePaths: [] }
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
    return { config: EMPTY_CONFIG, extendsPaths, referencePaths }
  }

  const rawBaseUrl = Reflect.get(compilerOptions, 'baseUrl')
  const hasExplicitBaseUrl = typeof rawBaseUrl === 'string' && rawBaseUrl.trim().length > 0
  let baseUrl = configDirRel
  if (hasExplicitBaseUrl) {
    const normalized = resolveTsconfigBaseUrl(rawBaseUrl, configDirRel, templateConfigDirRel)
    if (normalized === null) {
      return { config: EMPTY_CONFIG, extendsPaths, referencePaths }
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
  return { config: { baseUrl, hasExplicitBaseUrl, rules }, extendsPaths, referencePaths }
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
  const bases: { path: string; directory: boolean }[] = []
  const seenBase = new Set<string>()
  const addBase = (candidate: { path: string; directory: boolean } | null): void => {
    const key = candidate ? `${candidate.directory ? 'd' : 'f'}\0${candidate.path}` : ''
    if (candidate && !seenBase.has(key)) {
      seenBase.add(key)
      bases.push(candidate)
    }
  }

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
      addBase(resolveTsconfigRuleTarget(rule.baseUrl, rule.configDir, target, capture))
    }
    if (rule.isExclusive) {
      break
    }
  }

  if (!matchedRule && bases.length === 0 && config.hasExplicitBaseUrl) {
    const path = normalizePosixUnderRoot(joinBaseAndTarget(config.baseUrl, specifier))
    addBase(path === null ? null : { path, directory: false })
  }
  const candidates: string[] = []
  const seen = new Set<string>()
  for (const base of bases) {
    const baseCandidates = base.directory
      ? buildEcmascriptIndexCandidatesForBase(base.path)
      : buildEcmascriptCandidatesForBase(base.path)
    for (const candidate of baseCandidates) {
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

/** Loads & caches `tsconfig.json` / `jsconfig.json` paths (merging 1-level `extends` and `references`). */
export async function loadWorktreeTsconfigPaths(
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
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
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
