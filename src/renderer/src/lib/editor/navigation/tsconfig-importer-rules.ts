import { normalizePosixUnderRoot } from './import-candidate-paths'
import type { TsconfigPathRule, TsconfigPathsConfig } from './tsconfig-paths-resolver'

/** Folders (optionally one extension) and files a referenced project compiles. */
export type ProjectOwnership = {
  files: readonly string[]
  folders: readonly { path: string; extension?: string }[]
  excluded: readonly string[]
  allowJs: boolean
}

export type ProjectFiles = {
  /** Unset when the config's file set can't be read exactly; such a project never takes over an alias. */
  owner?: ProjectOwnership
  listedFiles: readonly string[]
}

export type ShadowedTsconfigRule = { rule: TsconfigPathRule; owner: ProjectOwnership }

const GLOB_CHARS = /[*?{[]/
// `**/*` and `**/*.ext` cover a whole folder, so they are the only globs read exactly.
const RECURSIVE_TAIL = /^\*\*\/\*(\.[\w.]+)?$/

function stringList(raw: object, key: string): string[] | undefined {
  const value: unknown = Reflect.get(raw, key)
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : undefined
}

function underConfigDir(configDir: string, path: string): string | null {
  const slashed = path.replace(/\\/g, '/')
  return normalizePosixUnderRoot(configDir ? `${configDir}/${slashed}` : slashed, {
    allowRoot: true
  })
}

function readIncludeFolder(
  configDir: string,
  pattern: string
): { path: string; extension?: string } | null {
  const slashed = pattern.replace(/\\/g, '/')
  const globStart = slashed.search(GLOB_CHARS)
  if (globStart === -1) {
    const path = underConfigDir(configDir, slashed)
    return path === null ? null : { path }
  }
  const literal = slashed.slice(0, globStart)
  const tail = RECURSIVE_TAIL.exec(slashed.slice(globStart))
  const path =
    tail && (literal === '' || literal.endsWith('/')) ? underConfigDir(configDir, literal) : null
  return path === null ? null : { path, extension: tail?.[1] }
}

/**
 * Reads which files a config compiles, only where that is exact: a config with `extends` (which can
 * pass on `include`/`exclude`/`baseUrl`), its own `references`, or an `include`/`exclude` glob other
 * than a whole folder gets no owner, so its alias never replaces the one Orca already uses.
 */
export function readProjectFiles(
  raw: object,
  configDir: string,
  hasReferences: boolean
): ProjectFiles {
  const files = stringList(raw, 'files')
  const isPresent = <T>(value: T | null): value is T => value !== null
  const listedFiles = (files ?? []).map((file) => underConfigDir(configDir, file)).filter(isPresent)
  if (hasReferences || Reflect.get(raw, 'extends') !== undefined) {
    return { listedFiles }
  }
  // Like tsc, `include` defaults to everything only when `files` is absent.
  const include = stringList(raw, 'include') ?? (files ? [] : ['**/*'])
  const compilerOptions: unknown = Reflect.get(raw, 'compilerOptions')
  const option = (key: string): unknown =>
    typeof compilerOptions === 'object' && compilerOptions !== null
      ? Reflect.get(compilerOptions, key)
      : undefined
  const outDir = option('outDir')
  // Like tsc, a missing `exclude` still leaves out dependency folders and `outDir`.
  const exclude = stringList(raw, 'exclude') ?? [
    'node_modules',
    'bower_components',
    'jspm_packages',
    ...(typeof outDir === 'string' && !GLOB_CHARS.test(outDir) ? [outDir] : [])
  ]
  const folders = include.map((pattern) => readIncludeFolder(configDir, pattern))
  if (folders.includes(null) || exclude.some((pattern) => GLOB_CHARS.test(pattern))) {
    return { listedFiles }
  }
  const excluded = exclude.map((pattern) => underConfigDir(configDir, pattern)).filter(isPresent)
  return {
    listedFiles,
    owner: {
      files: listedFiles,
      folders: folders.filter(isPresent),
      excluded,
      allowJs: option('allowJs') === true
    }
  }
}

function isInside(path: string, folder: string): boolean {
  return folder === '' || path === folder || path.startsWith(`${folder}/`)
}

const TS_FILE = /\.(?:ts|tsx|mts|cts)$/
const JS_FILE = /\.(?:js|jsx|mjs|cjs)$/

function owns(owner: ProjectOwnership, path: string): boolean {
  // Like tsc, `exclude` only filters what `include` finds, never a listed file.
  if (owner.files.includes(path)) {
    return true
  }
  const compiled = TS_FILE.test(path) || (owner.allowJs && JS_FILE.test(path))
  return (
    owner.folders.some(
      (folder) =>
        isInside(path, folder.path) &&
        (folder.extension ? path.endsWith(folder.extension) : compiled)
    ) && !owner.excluded.some((excluded) => isInside(path, excluded))
  )
}

const withTargets = (rule: TsconfigPathRule, targets: readonly string[]): TsconfigPathRule[] =>
  targets.length > 0 ? [{ ...rule, targets }] : []

function samePattern(a: TsconfigPathRule, b: TsconfigPathRule): boolean {
  return a.prefix === b.prefix && a.suffix === b.suffix && a.hasWildcard === b.hasWildcard
}

/**
 * Like tsc, a file that a referenced project compiles resolves an alias with that project's own rule
 * first, with the rule Orca used before kept after it. Every other rule and file is unchanged.
 */
export function rulesForImporter(
  config: TsconfigPathsConfig,
  importerRelativePath: string | undefined
): readonly TsconfigPathRule[] {
  const shadowed = config.shadowedRules ?? []
  if (
    importerRelativePath === undefined ||
    shadowed.length === 0 ||
    config.listedFiles?.includes(importerRelativePath)
  ) {
    return config.rules
  }
  return config.rules.flatMap((rule) => {
    const own = shadowed.find(
      (entry) => samePattern(entry.rule, rule) && owns(entry.owner, importerRelativePath)
    )
    if (!own) {
      return [rule]
    }
    // Why: candidates share one cap, so the old rule's first target comes right after the own one's.
    return [
      ...withTargets(own.rule, own.rule.targets.slice(0, 1)),
      ...withTargets(rule, rule.targets.slice(0, 1)),
      ...withTargets(own.rule, own.rule.targets.slice(1)),
      ...withTargets(rule, rule.targets.slice(1))
    ]
  })
}
