import { normalizePosixUnderRoot } from './import-candidate-paths'
import { joinBaseAndTarget, resolveTsconfigBaseUrl } from './tsconfig-config-dir'
import type { TsconfigPathRule } from './tsconfig-paths-resolver'

export type TsconfigProjectScope = {
  files: readonly string[]
  hasExplicitFiles: boolean
  include: readonly string[]
  hasExplicitInclude: boolean
  exclude: readonly string[]
  hasExplicitExclude: boolean
  allowJs?: boolean
  checkJs?: boolean
  outDir?: string
  isJsConfig: boolean
  incompleteInheritance?: boolean
}

export type TsconfigProject = {
  configPath: string
  configDir: string
  baseUrl: string
  hasExplicitBaseUrl: boolean
  rules: readonly TsconfigPathRule[]
  scope: TsconfigProjectScope
}

export type SelectOwningProjectsOptions = {
  ignoreCase?: boolean
}

const CONFIG_DIR_TEMPLATE = '${configDir}'
const IMPLICIT_EXCLUDED_SEGMENTS = new Set(['node_modules', 'bower_components', 'jspm_packages'])
const TS_EXTENSIONS = ['.d.mts', '.d.cts', '.d.ts', '.ts', '.tsx', '.mts', '.cts'] as const
const JS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs'] as const

const foldCase = (value: string, ignoreCase: boolean): string =>
  ignoreCase ? value.toLowerCase() : value

function isJsConfigPath(configPath: string, ignoreCase: boolean): boolean {
  const path = foldCase(configPath, ignoreCase)
  return path === 'jsconfig.json' || path.endsWith('/jsconfig.json')
}

function isJsEnabled(scope: TsconfigProjectScope): boolean {
  return (
    scope.allowJs === true ||
    (scope.allowJs !== false && (scope.checkJs === true || scope.isJsConfig))
  )
}

function projectHasRootFiles(project: TsconfigProject): boolean {
  const { scope } = project
  if (scope.files.length > 0) {
    return true
  }
  return scope.hasExplicitInclude ? scope.include.length > 0 : !scope.hasExplicitFiles
}

function isUnderConfigDir(filePath: string, configDir: string, ignoreCase: boolean): boolean {
  return (
    !configDir || foldCase(filePath, ignoreCase).startsWith(`${foldCase(configDir, ignoreCase)}/`)
  )
}

function normalizeConfigPathEntry(
  rawEntry: string,
  configDirRel: string,
  templateConfigDirRel: string,
  allowRoot: boolean
): string | null {
  if (!rawEntry || rawEntry.includes('\0')) {
    return null
  }
  const slashed = rawEntry.trim().replace(/\\/g, '/')
  if (!slashed) {
    return null
  }
  const expanded = slashed.startsWith(CONFIG_DIR_TEMPLATE)
    ? joinBaseAndTarget(templateConfigDirRel, `./${slashed.slice(CONFIG_DIR_TEMPLATE.length)}`)
    : joinBaseAndTarget(configDirRel, slashed)
  return normalizePosixUnderRoot(expanded, { allowRoot })
}

function parsePatternList(
  rawValue: unknown,
  configDirRel: string,
  templateConfigDirRel: string
): { hasExplicit: boolean; entries: string[] } {
  if (!Array.isArray(rawValue)) {
    return { hasExplicit: false, entries: [] }
  }
  const entries: string[] = []
  for (const item of rawValue) {
    if (typeof item !== 'string') {
      continue
    }
    const rawTrimmed = item.trim().replace(/\\/g, '/')
    const normalized = normalizeConfigPathEntry(
      rawTrimmed,
      configDirRel,
      templateConfigDirRel,
      true
    )
    if (normalized === null) {
      continue
    }
    const isExplicitDir =
      rawTrimmed === CONFIG_DIR_TEMPLATE || /(?:^|\/)\.\.?$|\/$/.test(rawTrimmed)
    entries.push(isExplicitDir && normalized ? `${normalized}/` : normalized)
  }
  return { hasExplicit: true, entries }
}

/** Parses TypeScript file-ownership metadata (`files`, `include`, `exclude`, JS flags, `outDir`). */
export function parseTsconfigOwnershipScope(
  raw: object,
  configDirRel: string,
  templateConfigDirRel: string,
  isJsConfig: boolean
): TsconfigProjectScope {
  const rawFiles: unknown = Reflect.get(raw, 'files')
  const hasExplicitFiles = Array.isArray(rawFiles)
  const files: string[] = []
  if (hasExplicitFiles) {
    for (const item of rawFiles) {
      if (typeof item !== 'string') {
        continue
      }
      const normalized = normalizeConfigPathEntry(item, configDirRel, templateConfigDirRel, false)
      if (normalized) {
        files.push(normalized)
      }
    }
  }
  const include = parsePatternList(Reflect.get(raw, 'include'), configDirRel, templateConfigDirRel)
  const exclude = parsePatternList(Reflect.get(raw, 'exclude'), configDirRel, templateConfigDirRel)
  const compilerOptions: unknown = Reflect.get(raw, 'compilerOptions')
  const co =
    typeof compilerOptions === 'object' && compilerOptions !== null ? compilerOptions : null
  const rawAllowJs: unknown = co ? Reflect.get(co, 'allowJs') : undefined
  const rawCheckJs: unknown = co ? Reflect.get(co, 'checkJs') : undefined
  const rawOutDir: unknown = co ? Reflect.get(co, 'outDir') : undefined
  const allowJs = typeof rawAllowJs === 'boolean' ? rawAllowJs : undefined
  const checkJs = typeof rawCheckJs === 'boolean' ? rawCheckJs : undefined
  const outDir =
    typeof rawOutDir === 'string' && rawOutDir.trim()
      ? (resolveTsconfigBaseUrl(rawOutDir, configDirRel, templateConfigDirRel) ?? undefined)
      : undefined
  return {
    files,
    hasExplicitFiles,
    include: include.entries,
    hasExplicitInclude: include.hasExplicit,
    exclude: exclude.entries,
    hasExplicitExclude: exclude.hasExplicit,
    allowJs,
    checkJs,
    outDir,
    isJsConfig
  }
}

export function mergeTsconfigOwnershipScope(
  child: TsconfigProjectScope,
  parent: TsconfigProjectScope
): TsconfigProjectScope {
  return {
    files: child.hasExplicitFiles ? child.files : parent.files,
    hasExplicitFiles: child.hasExplicitFiles || parent.hasExplicitFiles,
    include: child.hasExplicitInclude ? child.include : parent.include,
    hasExplicitInclude: child.hasExplicitInclude || parent.hasExplicitInclude,
    exclude: child.hasExplicitExclude ? child.exclude : parent.exclude,
    hasExplicitExclude: child.hasExplicitExclude || parent.hasExplicitExclude,
    allowJs: child.allowJs ?? parent.allowJs,
    checkJs: child.checkJs ?? parent.checkJs,
    outDir: child.outDir ?? parent.outDir,
    isJsConfig: child.isJsConfig || parent.isJsConfig,
    ...(child.incompleteInheritance || parent.incompleteInheritance
      ? { incompleteInheritance: true }
      : {})
  }
}

function toNormalizedPattern(rawPattern: string): readonly string[] {
  const trailingSlash = rawPattern.endsWith('/')
  const cleaned = trailingSlash ? rawPattern.slice(0, -1) : rawPattern
  if (!cleaned) {
    return ['**', '*']
  }
  const segments = cleaned.split('/')
  const last = segments.at(-1) ?? ''
  const isDirShorthand =
    trailingSlash || (!last.includes('*') && !last.includes('?') && !last.includes('.'))
  return isDirShorthand ? [...segments, '**', '*'] : segments
}

function matchSegment(pattern: string, text: string): boolean {
  let p = 0
  let t = 0
  let starIdx = -1
  let matchIdx = 0
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
      p += 1
      t += 1
    } else if (p < pattern.length && pattern[p] === '*') {
      starIdx = p
      matchIdx = t
      p += 1
    } else if (starIdx !== -1) {
      p = starIdx + 1
      matchIdx += 1
      t = matchIdx
    } else {
      return false
    }
  }
  while (p < pattern.length && pattern[p] === '*') {
    p += 1
  }
  return p === pattern.length
}

function matchGlobSegments(patternSegs: readonly string[], pathSegs: readonly string[]): boolean {
  let p = 0
  let t = 0
  let starPat = -1
  let starPath = 0
  while (t < pathSegs.length) {
    if (p < patternSegs.length && patternSegs[p] === '**') {
      starPat = p
      starPath = t
      p += 1
    } else if (p < patternSegs.length && matchSegment(patternSegs[p], pathSegs[t])) {
      p += 1
      t += 1
    } else if (starPat !== -1) {
      p = starPat + 1
      starPath += 1
      t = starPath
    } else {
      return false
    }
  }
  while (p < patternSegs.length && patternSegs[p] === '**') {
    p += 1
  }
  return p === patternSegs.length
}

function hasSupportedExtension(filePath: string, jsEnabled: boolean): boolean {
  const lower = filePath.toLowerCase()
  if (TS_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return true
  }
  return jsEnabled && JS_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

function isImplicitlyExcluded(
  pathSegs: readonly string[],
  filePath: string,
  outDir: string | undefined
): boolean {
  if (pathSegs.some((seg) => IMPLICIT_EXCLUDED_SEGMENTS.has(seg))) {
    return true
  }
  if (outDir === undefined) {
    return false
  }
  return outDir === '' || filePath === outDir || filePath.startsWith(`${outDir}/`)
}

function matchOwnershipTier(
  project: TsconfigProject,
  cmpFile: string,
  cmpSegs: readonly string[],
  ignoreCase: boolean
): 0 | 1 | 2 {
  const { scope } = project
  // TypeScript applies `exclude` only to `include` discovery, never explicit `files` entries.
  if (scope.files.some((entry) => foldCase(entry, ignoreCase) === cmpFile)) {
    return 2
  }
  const effectiveInclude = scope.hasExplicitInclude
    ? scope.include
    : scope.hasExplicitFiles || scope.incompleteInheritance
      ? []
      : [project.configDir ? `${project.configDir}/**/*` : '**/*']
  if (effectiveInclude.length === 0) {
    return 0
  }
  if (!hasSupportedExtension(cmpFile, isJsEnabled(scope))) {
    return 0
  }
  const excluded = scope.hasExplicitExclude
    ? scope.exclude.some((pat) =>
        matchGlobSegments(toNormalizedPattern(foldCase(pat, ignoreCase)), cmpSegs)
      )
    : isImplicitlyExcluded(
        cmpSegs,
        cmpFile,
        scope.outDir === undefined ? undefined : foldCase(scope.outDir, ignoreCase)
      )
  if (excluded) {
    return 0
  }
  return effectiveInclude.some((rawInclude) =>
    matchGlobSegments(toNormalizedPattern(foldCase(rawInclude, ignoreCase)), cmpSegs)
  )
    ? 1
    : 0
}

/** Returns matching projects ranked by `files` before `include`, deeper `configDir`, then order. */
export function selectOwningProjectsForFile(
  projects: readonly TsconfigProject[],
  importerRelativePath: string,
  options?: SelectOwningProjectsOptions
): TsconfigProject[] {
  const normalized = normalizePosixUnderRoot(importerRelativePath)
  if (!normalized || projects.length === 0) {
    return []
  }
  const ignoreCase = Boolean(options?.ignoreCase)
  const cmpFile = foldCase(normalized, ignoreCase)
  const cmpSegs = cmpFile.split('/')
  const matches: {
    project: TsconfigProject
    tier: 1 | 2
    depth: number
    isJsConfig: 0 | 1
    index: number
  }[] = []
  for (let i = 0; i < projects.length; i += 1) {
    const project = projects[i]
    const tier = matchOwnershipTier(project, cmpFile, cmpSegs, ignoreCase)
    if (tier !== 0) {
      const depth = project.configDir ? project.configDir.split('/').length : 0
      const isJsConfig = isJsConfigPath(project.configPath, ignoreCase) ? 1 : 0
      matches.push({ project, tier, depth, isJsConfig, index: i })
    }
  }
  matches.sort(
    (a, b) =>
      b.tier - a.tier || b.depth - a.depth || a.isJsConfig - b.isJsConfig || a.index - b.index
  )
  return matches.map((m) => m.project)
}

function extractEntryBaseDir(rawEntry: string, isFileEntry: boolean): string {
  const trailingSlash = rawEntry.endsWith('/')
  const cleaned = trailingSlash ? rawEntry.slice(0, -1) : rawEntry
  if (!cleaned) {
    return ''
  }
  const segments = cleaned.split('/')
  const wildcardIdx = segments.findIndex((seg) => seg.includes('*') || seg.includes('?'))
  if (wildcardIdx !== -1) {
    return segments.slice(0, wildcardIdx).join('/')
  }
  if (isFileEntry) {
    return segments.slice(0, -1).join('/')
  }
  const last = segments.at(-1) ?? ''
  const isDirShorthand = trailingSlash || !last.includes('.')
  return (isDirShorthand ? segments : segments.slice(0, -1)).join('/')
}

function getMatchingEntryDepth(
  project: TsconfigProject,
  cmpFile: string,
  ignoreCase: boolean
): number {
  const { scope } = project
  let best = -1
  const consider = (rawEntry: string, isFileEntry: boolean): void => {
    const baseDir = foldCase(extractEntryBaseDir(rawEntry, isFileEntry), ignoreCase)
    if (!baseDir || cmpFile.startsWith(`${baseDir}/`)) {
      const depth = baseDir ? baseDir.split('/').length : 0
      if (depth > best) {
        best = depth
      }
    }
  }
  for (const file of scope.files) {
    consider(file, true)
  }
  if (scope.hasExplicitInclude) {
    for (const pat of scope.include) {
      consider(pat, false)
    }
  } else if (!scope.hasExplicitFiles) {
    consider(project.configDir ? `${project.configDir}/` : '', false)
  }
  return best
}

/**
 * Fallback for files reached through imports without matching `files` or `include`.
 * Ranks by the deepest enclosing entry directory (preserving case sensitivity on POSIX)
 * and requires a single alias/baseUrl-defining candidate so sibling projects never share rules.
 */
export function selectImportedFallbackProject(
  projects: readonly TsconfigProject[],
  importerRelativePath: string,
  options?: SelectOwningProjectsOptions
): TsconfigProject | undefined {
  const normalized = normalizePosixUnderRoot(importerRelativePath)
  if (!normalized || projects.length === 0) {
    return undefined
  }
  const ignoreCase = Boolean(options?.ignoreCase)
  const cmpFile = foldCase(normalized, ignoreCase)
  const cmpSegs = cmpFile.split('/')
  if (cmpSegs.some((seg) => IMPLICIT_EXCLUDED_SEGMENTS.has(seg))) {
    return undefined
  }
  let maxDepth = -1
  let deepest: TsconfigProject[] = []
  for (const project of projects) {
    if (
      !projectHasRootFiles(project) ||
      !isUnderConfigDir(normalized, project.configDir, ignoreCase)
    ) {
      continue
    }
    const cmpOutDir =
      project.scope.outDir === undefined ? undefined : foldCase(project.scope.outDir, ignoreCase)
    if (isImplicitlyExcluded(cmpSegs, cmpFile, cmpOutDir)) {
      continue
    }
    const depth = getMatchingEntryDepth(project, cmpFile, ignoreCase)
    if (depth === -1) {
      continue
    }
    if (depth > maxDepth) {
      maxDepth = depth
      deepest = [project]
    } else if (depth === maxDepth) {
      deepest.push(project)
    }
  }
  if (deepest.length === 0) {
    return undefined
  }
  const supported = deepest.filter((project) =>
    hasSupportedExtension(normalized, isJsEnabled(project.scope))
  )
  if (supported.length === 0) {
    return undefined
  }
  const jsFile = JS_EXTENSIONS.some((ext) => cmpFile.toLowerCase().endsWith(ext))
  const preferred = supported.filter((project) => {
    const isJs = isJsConfigPath(project.configPath, ignoreCase)
    return jsFile ? isJs : !isJs
  })
  const pool = preferred.length > 0 ? preferred : supported
  if (pool.length !== 1) {
    return undefined
  }
  const [candidate] = pool
  return candidate.rules.length > 0 || candidate.hasExplicitBaseUrl ? candidate : undefined
}
