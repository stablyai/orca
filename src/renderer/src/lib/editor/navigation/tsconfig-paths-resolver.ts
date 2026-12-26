import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { createTimedLruCache } from './definition-candidate-ranking'
import {
  buildEcmascriptCandidatesForBase,
  joinWorktreePath,
  normalizePosixUnderRoot
} from './import-candidate-paths'
import {
  joinBaseAndTarget,
  readTsconfigEmitDirs,
  resolveTsconfigBaseUrl,
  resolveTsconfigRuleTarget,
  type TsconfigEmitDirs
} from './tsconfig-config-dir'
import { MAX_RULES, mergeTsconfigConfigs, sortTsconfigRules } from './tsconfig-config-merge'
import { isConfirmedFileNotFoundError } from '../../../../../shared/file-write/file-write-disk-precondition'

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
  emitDirs?: TsconfigEmitDirs
}

type ParsedTsconfig = {
  config: TsconfigPathsConfig
  extendsPaths: readonly string[]
  referencePaths: readonly string[]
}

const EMPTY_CONFIG: TsconfigPathsConfig = { baseUrl: '', rules: [] }
const CACHE_MAX_CONFIGS = 32
const CACHE_TTL_MS = 30_000
const MAX_TSCONFIG_BYTES = 256 * 1024
const MAX_REFERENCE_CONFIGS = 6
const MAX_ALIAS_CANDIDATES = 64

const configCache = createTimedLruCache<TsconfigPathsConfig>(CACHE_MAX_CONFIGS, CACHE_TTL_MS)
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

  const emitDirs = readTsconfigEmitDirs(compilerOptions, configDirRel, templateConfigDirRel)
  const rawBaseUrl = Reflect.get(compilerOptions, 'baseUrl')
  const hasExplicitBaseUrl = typeof rawBaseUrl === 'string' && rawBaseUrl.trim().length > 0
  let baseUrl = configDirRel
  if (hasExplicitBaseUrl) {
    const normalized = resolveTsconfigBaseUrl(rawBaseUrl, configDirRel, templateConfigDirRel)
    if (normalized === null) {
      return { config: { ...EMPTY_CONFIG, emitDirs }, extendsPaths, referencePaths }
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
  return { config: { baseUrl, hasExplicitBaseUrl, rules, emitDirs }, extendsPaths, referencePaths }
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

/** Loads & caches the `tsconfig.json` / `jsconfig.json` in `configDirRel` (merging 1-level `extends` and `references`). */
export async function loadWorktreeTsconfigPaths(
  worktreePath: string,
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>,
  cacheScopeKey = 'local',
  configDirRel = ''
): Promise<TsconfigPathsConfig> {
  const key = `${cacheScopeKey}\0${worktreePath}\0${configDirRel}`
  const cached = configCache.get(key)
  if (cached) {
    return cached
  }
  const existingFlight = inFlightLoads.get(key)
  if (existingFlight) {
    return existingFlight
  }
  const promise = loadTsconfigUncached(worktreePath, readFile, configDirRel)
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
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>,
  configDirRel: string
): Promise<{ config: TsconfigPathsConfig; cacheable: boolean }> {
  const readSubConfig = async (
    relCandidate: string,
    templateConfigDirRel?: string
  ): Promise<TsconfigPathsConfig> => {
    const parentRel = normalizePosixUnderRoot(
      joinBaseAndTarget(
        configDirRel,
        relCandidate.endsWith('.json') ? relCandidate : `${relCandidate}.json`
      )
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
      fileData = await readFile(
        joinWorktreePath(worktreePath, joinBaseAndTarget(configDirRel, name))
      )
    } catch (error) {
      sawTransportError ||= !isConfirmedFileNotFoundError(error)
      continue
    }
    if (!fileData || fileData.isBinary || fileData.content.length > MAX_TSCONFIG_BYTES) {
      continue
    }
    const parsed = parseTsconfigPathsJson(fileData.content, configDirRel)
    if (parsed.extendsPaths.length === 0 && parsed.referencePaths.length === 0) {
      return { config: parsed.config, cacheable: true }
    }
    const [extendedConfigs, referencedConfigs] = await Promise.all([
      Promise.all(parsed.extendsPaths.map((p) => readSubConfig(p, configDirRel))),
      Promise.all(parsed.referencePaths.map((p) => readSubConfig(p)))
    ])
    const merged = mergeTsconfigConfigs(parsed.config, extendedConfigs, referencedConfigs)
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
