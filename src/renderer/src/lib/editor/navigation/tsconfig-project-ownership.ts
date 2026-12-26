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

const CONFIG_DIR_TEMPLATE = '${configDir}'
const IMPLICIT_EXCLUDED_SEGMENTS = new Set(['node_modules', 'bower_components', 'jspm_packages'])
const TS_EXTENSIONS = ['.d.mts', '.d.cts', '.d.ts', '.ts', '.tsx', '.mts', '.cts'] as const
const JS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs'] as const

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
  filePath: string,
  pathSegs: readonly string[]
): 0 | 1 | 2 {
  const { scope } = project
  // TypeScript applies `exclude` only to `include` discovery, never explicit `files` entries.
  if (scope.files.includes(filePath)) {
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
  const jsEnabled =
    scope.allowJs === true ||
    (scope.allowJs !== false && (scope.checkJs === true || scope.isJsConfig))
  if (!hasSupportedExtension(filePath, jsEnabled)) {
    return 0
  }
  const excluded = scope.hasExplicitExclude
    ? scope.exclude.some((pat) => matchGlobSegments(toNormalizedPattern(pat), pathSegs))
    : isImplicitlyExcluded(pathSegs, filePath, scope.outDir)
  if (excluded) {
    return 0
  }
  return effectiveInclude.some((rawInclude) =>
    matchGlobSegments(toNormalizedPattern(rawInclude), pathSegs)
  )
    ? 1
    : 0
}

/** Returns matching projects ranked by `files` before `include`, deeper `configDir`, then order. */
export function selectOwningProjectsForFile(
  projects: readonly TsconfigProject[],
  importerRelativePath: string
): TsconfigProject[] {
  const normalized = normalizePosixUnderRoot(importerRelativePath)
  if (!normalized || projects.length === 0) {
    return []
  }
  const pathSegs = normalized.split('/')
  const matches: {
    project: TsconfigProject
    tier: 1 | 2
    depth: number
    isJsConfig: 0 | 1
    index: number
  }[] = []
  for (let i = 0; i < projects.length; i += 1) {
    const project = projects[i]
    const tier = matchOwnershipTier(project, normalized, pathSegs)
    if (tier !== 0) {
      const depth = project.configDir ? project.configDir.split('/').length : 0
      const isJsConfig =
        project.configPath === 'jsconfig.json' || project.configPath.endsWith('/jsconfig.json')
          ? 1
          : 0
      matches.push({ project, tier, depth, isJsConfig, index: i })
    }
  }
  matches.sort(
    (a, b) =>
      b.tier - a.tier || b.depth - a.depth || a.isJsConfig - b.isJsConfig || a.index - b.index
  )
  return matches.map((m) => m.project)
}
