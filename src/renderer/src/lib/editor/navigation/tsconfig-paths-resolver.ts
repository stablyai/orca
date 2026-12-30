import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import {
  buildEcmascriptCandidatesForBase,
  buildEcmascriptIndexCandidates,
  normalizePosixUnderRoot
} from './import-candidate-paths'
import {
  joinBaseAndTarget,
  resolveTsconfigBaseUrl,
  expandTsconfigRuleTarget
} from './tsconfig-config-dir'
import {
  parseTsconfigOwnershipScope,
  selectImportedFallbackProject,
  selectOwningProjectsForFile,
  type TsconfigProject,
  type TsconfigProjectScope
} from './tsconfig-project-ownership'

export {
  clearTsconfigPathsCache,
  loadWorktreeTsconfigPaths,
  type LoadWorktreeTsconfigOptions,
  type TsconfigPathsProbe
} from './tsconfig-project-loader'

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
  hasExplicitPaths?: boolean
  incomplete?: boolean
  /** True only when `incomplete` stems solely from unhandled package-based `extends`. */
  incompleteFromUnhandledExtendsOnly?: boolean
  ignoreCase?: boolean
  rules: readonly TsconfigPathRule[]
  projects?: readonly TsconfigProject[]
}

export type ParsedTsconfig = {
  config: TsconfigPathsConfig
  extendsPaths: readonly string[]
  referencePaths: readonly string[]
  scope: TsconfigProjectScope
  invalid?: boolean
  truncated?: boolean
  extendsTruncated?: boolean
  discoveryTruncated?: boolean
}

const EMPTY_SCOPE: TsconfigProjectScope = {
  files: [],
  hasExplicitFiles: false,
  include: [],
  hasExplicitInclude: false,
  exclude: [],
  hasExplicitExclude: false,
  isJsConfig: false
}
export const EMPTY_CONFIG: TsconfigPathsConfig = { baseUrl: '', rules: [] }
export const MAX_TSCONFIG_BYTES = 256 * 1024
const MAX_REFERENCE_CONFIGS = 32
const MAX_EXTENDS_PER_CONFIG = 8
const MAX_RULES = 128
const MAX_ALIAS_CANDIDATES = 64

/** Parses `compilerOptions.baseUrl`, `compilerOptions.paths`, and ownership metadata from JSONC. */
export function parseTsconfigPathsJson(
  jsonText: string,
  configDirRel = '',
  templateConfigDirRel = configDirRel,
  isJsConfig = false
): ParsedTsconfig {
  const errors: ParseError[] = []
  const raw: unknown = parseJsonc(withoutByteOrderMark(jsonText), errors, {
    allowTrailingComma: true
  })
  if (errors.length > 0 || typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {
      config: EMPTY_CONFIG,
      extendsPaths: [],
      referencePaths: [],
      scope: EMPTY_SCOPE,
      invalid: true
    }
  }
  const scope = parseTsconfigOwnershipScope(raw, configDirRel, templateConfigDirRel, isJsConfig)
  const rawExtends: unknown = Reflect.get(raw, 'extends')
  const extendsStrings = (
    Array.isArray(rawExtends) ? rawExtends : typeof rawExtends === 'string' ? [rawExtends] : []
  )
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().replace(/\\/g, '/'))
    .filter((slashed) => slashed.length > 0)
  const rawExtendsItems = extendsStrings.filter(
    (slashed) => slashed.startsWith('./') || slashed.startsWith('../')
  )
  const hasUnhandledExtends = extendsStrings.length > rawExtendsItems.length
  // Preserve last occurrence so TypeScript 5.0+ array `extends` precedence stays intact.
  const dedupedExtends = [...new Set(rawExtendsItems.toReversed())].toReversed()
  const extendsPaths = dedupedExtends.slice(-MAX_EXTENDS_PER_CONFIG)
  const rawRefs: unknown = Reflect.get(raw, 'references')
  const validRefs = Array.isArray(rawRefs)
    ? rawRefs
        .map((ref) => (typeof ref === 'object' && ref !== null ? Reflect.get(ref, 'path') : null))
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    : []
  const referencePaths = validRefs.slice(0, MAX_REFERENCE_CONFIGS).map((rawPath) => {
    const clean = rawPath.trim().replace(/\\/g, '/')
    return clean.endsWith('.json') ? clean : `${clean.replace(/\/+$/, '')}/tsconfig.json`
  })
  const discoveryTruncated =
    dedupedExtends.length > MAX_EXTENDS_PER_CONFIG || validRefs.length > MAX_REFERENCE_CONFIGS
  const extendsTruncated = hasUnhandledExtends || dedupedExtends.length > MAX_EXTENDS_PER_CONFIG
  const truncated = extendsTruncated || discoveryTruncated
  const meta = {
    ...(truncated ? { truncated: true } : {}),
    ...(extendsTruncated ? { extendsTruncated: true } : {}),
    ...(discoveryTruncated ? { discoveryTruncated: true } : {})
  }
  const compilerOptions: unknown = Reflect.get(raw, 'compilerOptions')
  if (typeof compilerOptions !== 'object' || compilerOptions === null) {
    return { config: EMPTY_CONFIG, extendsPaths, referencePaths, scope, ...meta }
  }
  const rawBaseUrl = Reflect.get(compilerOptions, 'baseUrl')
  const hasExplicitBaseUrl = typeof rawBaseUrl === 'string' && rawBaseUrl.trim().length > 0
  let baseUrl = configDirRel
  if (hasExplicitBaseUrl) {
    const normalized = resolveTsconfigBaseUrl(rawBaseUrl, configDirRel, templateConfigDirRel)
    if (normalized === null) {
      return { config: EMPTY_CONFIG, extendsPaths, referencePaths, scope, ...meta }
    }
    baseUrl = normalized
  }
  const rawPaths: unknown = Reflect.get(compilerOptions, 'paths')
  const hasExplicitPaths =
    typeof rawPaths === 'object' && rawPaths !== null && !Array.isArray(rawPaths)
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
      if (starIdx !== -1 && pattern.includes('*', starIdx + 1)) {
        continue
      }
      rules.push({
        prefix: starIdx === -1 ? pattern : pattern.slice(0, starIdx),
        suffix: starIdx === -1 ? '' : pattern.slice(starIdx + 1),
        hasWildcard: starIdx !== -1,
        ...resolution
      })
    }
  }
  sortTsconfigRules(rules)
  return {
    config: { baseUrl, hasExplicitBaseUrl, hasExplicitPaths, rules },
    extendsPaths,
    referencePaths,
    scope,
    ...meta
  }
}

function sortTsconfigRules(rules: TsconfigPathRule[]): void {
  // TypeScript matches longest literal prefix first, with exact matches before wildcards.
  rules.sort((a, b) =>
    a.hasWildcard !== b.hasWildcard ? (a.hasWildcard ? 1 : -1) : b.prefix.length - a.prefix.length
  )
}

/** Applies TypeScript `extends` semantics: a child `paths` object replaces the parent's in full. */
export function mergeExtendedTsconfig(
  child: TsconfigPathsConfig,
  parent: TsconfigPathsConfig
): TsconfigPathsConfig {
  const hasExplicitBaseUrl = Boolean(child.hasExplicitBaseUrl || parent.hasExplicitBaseUrl)
  const baseUrl = child.hasExplicitBaseUrl
    ? child.baseUrl
    : parent.hasExplicitBaseUrl
      ? parent.baseUrl
      : child.baseUrl
  const hasExplicitPaths = Boolean(child.hasExplicitPaths || parent.hasExplicitPaths)
  const rawRules = child.hasExplicitPaths ? child.rules : parent.rules
  const rules = hasExplicitBaseUrl
    ? rawRules.map((rule) => (rule.baseUrl === baseUrl ? rule : { ...rule, baseUrl }))
    : rawRules
  return { baseUrl, hasExplicitBaseUrl, hasExplicitPaths, rules }
}

export function mergeTsconfigConfigs(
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

function collectAliasTargets(
  specifier: string,
  rules: readonly TsconfigPathRule[],
  baseUrl: string,
  firstMatchOnly = false
): { matchedRule: boolean; targets: Set<string> } {
  const targets = new Set<string>()
  let matchedRule = false
  for (const rule of rules) {
    const ruleBase = rule.baseUrl ?? baseUrl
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
      const expanded = expandTsconfigRuleTarget(ruleBase, rule.configDir, target, capture)
      if (expanded !== null) {
        targets.add(expanded)
      }
    }
    if (firstMatchOnly || rule.isExclusive) {
      break
    }
  }
  return { matchedRule, targets }
}

function expandAliasTargets(targets: Iterable<string>): string[] {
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

/** Resolves a non-relative specifier against the importing file's owning project `paths` (no merged fallback). */
export function buildTsconfigAliasCandidates(
  specifier: string,
  config: TsconfigPathsConfig,
  importerRelativePath?: string
): string[] {
  if (
    !specifier ||
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.includes('\0')
  ) {
    return []
  }
  const hasProjects = config.projects !== undefined
  const ownershipOptions = config.ignoreCase ? { ignoreCase: true } : undefined
  const projects = config.projects ?? []
  const owner =
    importerRelativePath && hasProjects
      ? selectOwningProjectsForFile(projects, importerRelativePath, ownershipOptions)[0]
      : undefined
  const fallbackOwner =
    importerRelativePath &&
    !owner &&
    hasProjects &&
    (!config.incomplete || config.incompleteFromUnhandledExtendsOnly === true)
      ? selectImportedFallbackProject(projects, importerRelativePath, ownershipOptions)
      : undefined
  if (importerRelativePath && !owner && !fallbackOwner && (hasProjects || config.incomplete)) {
    return []
  }
  const source = owner ?? fallbackOwner ?? config
  const match = collectAliasTargets(
    specifier,
    source.rules,
    source.baseUrl,
    Boolean(owner ?? fallbackOwner)
  )
  if (match.matchedRule) {
    return expandAliasTargets(match.targets)
  }
  return source.hasExplicitBaseUrl
    ? expandAliasTargets([joinBaseAndTarget(source.baseUrl, specifier)])
    : []
}
