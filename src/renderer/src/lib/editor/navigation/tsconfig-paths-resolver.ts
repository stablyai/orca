import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { createTimedLruCache } from './definition-candidate-ranking'
import {
  buildEcmascriptCandidatesForBase,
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
  /** Every `paths` object that declares this rule; TypeScript uses one pattern per object. */
  pathsMaps: object[]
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
      const starIdx = pattern.indexOf('*')
      if (starIdx === -1) {
        rules.push({
          prefix: pattern,
          suffix: '',
          hasWildcard: false,
          targets,
          baseUrl,
          configDir: templateConfigDirRel,
          pathsMaps: [rawPaths]
        })
      } else if (!pattern.includes('*', starIdx + 1)) {
        rules.push({
          prefix: pattern.slice(0, starIdx),
          suffix: pattern.slice(starIdx + 1),
          hasWildcard: true,
          targets,
          baseUrl,
          configDir: templateConfigDirRel,
          pathsMaps: [rawPaths]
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

function resolveRuleTargets(rule: TsconfigPathRule, capture?: string): (string | null)[] {
  return rule.targets.map((target) =>
    resolveTsconfigRuleTarget(rule.baseUrl, rule.configDir, target, capture)
  )
}

function sharesTarget(a: TsconfigPathRule, b: TsconfigPathRule): boolean {
  const targets = resolveRuleTargets(a)
  return resolveRuleTargets(b).some((target) => target !== null && targets.includes(target))
}

function mergeTsconfigConfigs(
  primary: TsconfigPathsConfig,
  parents: readonly TsconfigPathsConfig[],
  references: readonly TsconfigPathsConfig[]
): TsconfigPathsConfig {
  const mergedRules: TsconfigPathRule[] = [...primary.rules]
  const ruleKey = (rule: TsconfigPathRule): string =>
    `${rule.prefix}*${rule.suffix}:${rule.hasWildcard}`
  const ruleByPattern = new Map(primary.rules.map((rule) => [ruleKey(rule), rule]))
  let { baseUrl, hasExplicitBaseUrl } = primary

  for (const extra of [...parents, ...references]) {
    if (!hasExplicitBaseUrl && extra.hasExplicitBaseUrl) {
      baseUrl = extra.baseUrl
      hasExplicitBaseUrl = true
    }
    for (const rule of extra.rules) {
      const key = ruleKey(rule)
      const kept = ruleByPattern.get(key)
      const isOverridden = parents.includes(extra) && kept && primary.rules.includes(kept)
      if (!kept && mergedRules.length < MAX_RULES) {
        ruleByPattern.set(key, rule)
        mergedRules.push(rule)
      } else if (kept && !isOverridden && sharesTarget(kept, rule)) {
        // The kept rule still serves this project when another one has a more specific alias.
        kept.pathsMaps.push(...rule.pathsMaps)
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
  const bases: string[] = []
  const seenBase = new Set<string>()
  const addBase = (candidate: string | null): void => {
    if (candidate && !seenBase.has(candidate)) {
      seenBase.add(candidate)
      bases.push(candidate)
    }
  }

  const matchedMaps = new Set<object>()
  for (const rule of config.rules) {
    const matches = rule.hasWildcard
      ? specifier.length >= rule.prefix.length + rule.suffix.length &&
        specifier.startsWith(rule.prefix) &&
        specifier.endsWith(rule.suffix)
      : specifier === rule.prefix
    // Rules are ordered most specific first, and TypeScript never tries a broader pattern.
    if (!matches || rule.pathsMaps.every((pathsMap) => matchedMaps.has(pathsMap))) {
      continue
    }
    rule.pathsMaps.forEach((pathsMap) => matchedMaps.add(pathsMap))
    const capture = rule.hasWildcard
      ? specifier.slice(rule.prefix.length, specifier.length - rule.suffix.length)
      : undefined
    resolveRuleTargets(rule, capture).forEach(addBase)
  }

  if (matchedMaps.size === 0 && bases.length === 0 && config.hasExplicitBaseUrl) {
    addBase(normalizePosixUnderRoot(joinBaseAndTarget(config.baseUrl, specifier)))
  }
  const candidates: string[] = []
  const seen = new Set<string>()
  for (const base of bases) {
    for (const candidate of buildEcmascriptCandidatesForBase(base)) {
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
  ): Promise<TsconfigPathsConfig> => {
    const parentRel = normalizePosixUnderRoot(
      relCandidate.endsWith('.json') ? relCandidate : `${relCandidate}.json`
    )
    if (!parentRel) {
      return EMPTY_CONFIG
    }
    const data = await readFile(joinWorktreePath(worktreePath, parentRel)).catch(() => null)
    if (!data || data.isBinary || data.content.length > MAX_TSCONFIG_BYTES) {
      return EMPTY_CONFIG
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
    const [parents, references] = await Promise.all([
      Promise.all(parsed.extendsPaths.map((p) => readSubConfig(p, ''))),
      Promise.all(parsed.referencePaths.map((p) => readSubConfig(p)))
    ])
    return { config: mergeTsconfigConfigs(parsed.config, parents, references), cacheable: true }
  }

  return { config: EMPTY_CONFIG, cacheable: !sawTransportError }
}
