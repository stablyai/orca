import { dirname, joinPath } from '@/lib/path'

/** Host reads for import navigation, routed to the source tab's owning host. */
export type ImportNavigationFileAccess = {
  /** One entry per path; false when absent or unverifiable. */
  pathsExist(paths: readonly string[]): Promise<boolean[]>
  /** Null when the path is missing, binary or unreadable. */
  readText(path: string): Promise<string | null>
}

export type ModuleResolutionContext = {
  fromFilePath: string
  /** Lookups for package.json and tsconfig stop here. */
  rootPath: string
}

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']
const KNOWN_EXTENSION = /\.(?:[cm]?[jt]sx?|d\.[cm]?ts|json|svelte|vue|astro)$/
// TS ESM writes the emitted extension; the source sits beside it with the TS one.
const EMITTED_TO_SOURCE: Record<string, string[]> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts']
}
const MAX_CONFIG_EXTENDS = 4

/** Resolves a module path the way bundlers do for project files; null for packages and misses. */
export async function resolveModuleSpecifier(
  access: ImportNavigationFileAccess,
  specifier: string,
  context: ModuleResolutionContext
): Promise<string | null> {
  const bases = await moduleBasePaths(access, specifier.replace(/\?.*$/, ''), context)
  const candidates = bases.flatMap(fileCandidates)
  if (candidates.length === 0) {
    return null
  }
  const exists = await access.pathsExist(candidates)
  return candidates[exists.indexOf(true)] ?? null
}

async function moduleBasePaths(
  access: ImportNavigationFileAccess,
  specifier: string,
  context: ModuleResolutionContext
): Promise<string[]> {
  if (specifier.startsWith('./') || specifier.startsWith('../') || specifier === '.') {
    return [normalizePath(joinPath(dirname(context.fromFilePath), specifier))]
  }
  if (specifier.startsWith('#')) {
    const subpath = await packageImportsTarget(access, specifier, context)
    if (subpath) {
      return [subpath]
    }
  }
  return tsconfigPathTargets(access, specifier, context)
}

function fileCandidates(base: string): string[] {
  const extension = /\.[cm]?jsx?$/.exec(base)?.[0]
  const emitted = extension ? (EMITTED_TO_SOURCE[extension] ?? []) : []
  const stem = extension ? base.slice(0, -extension.length) : base
  return [
    ...emitted.map((source) => stem + source),
    // An extensionless base may name a directory, which must not open as a file.
    ...(KNOWN_EXTENSION.test(base) ? [base] : SOURCE_EXTENSIONS.map((source) => base + source)),
    ...SOURCE_EXTENSIONS.map((source) => joinPath(base, `index${source}`))
  ]
}

/** Node subpath imports (`"imports": { "#lib/*": "./src/lib/*" }`) from the nearest package.json. */
async function packageImportsTarget(
  access: ImportNavigationFileAccess,
  specifier: string,
  context: ModuleResolutionContext
): Promise<string | null> {
  for (const directory of ancestorDirectories(context)) {
    const manifest = parseJsonLoose(await access.readText(joinPath(directory, 'package.json')))
    if (!manifest) {
      continue
    }
    // Node stops at the nearest package.json, whether or not it declares imports.
    const imports = isRecord(manifest.imports) ? manifest.imports : null
    const target = imports ? matchSubpathPattern(imports, specifier) : null
    return target && target.startsWith('./') ? normalizePath(joinPath(directory, target)) : null
  }
  return null
}

function matchSubpathPattern(map: Record<string, unknown>, specifier: string): string | null {
  const exact = map[specifier]
  if (exact !== undefined) {
    return conditionalTarget(exact)
  }
  // Node prefers the longest prefix before `*`.
  const patterns = Object.keys(map)
    .filter((key) => key.split('*').length === 2)
    .sort((a, b) => b.indexOf('*') - a.indexOf('*'))
  for (const key of patterns) {
    const [prefix = '', suffix = ''] = key.split('*')
    if (
      specifier.length >= key.length - 1 &&
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix)
    ) {
      const captured = specifier.slice(prefix.length, specifier.length - suffix.length)
      return conditionalTarget(map[key])?.replaceAll('*', captured) ?? null
    }
  }
  return null
}

/** First string target in condition order; editors want source, so any matching condition will do. */
function conditionalTarget(value: unknown): string | null {
  if (typeof value === 'string') {
    return value
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const target = conditionalTarget(item)
      if (target) {
        return target
      }
    }
    return null
  }
  if (isRecord(value)) {
    for (const item of Object.values(value)) {
      const target = conditionalTarget(item)
      if (target) {
        return target
      }
    }
  }
  return null
}

type PathMappings = { baseUrl: string | null; paths: Record<string, string[]>; pathsBase: string }

async function tsconfigPathTargets(
  access: ImportNavigationFileAccess,
  specifier: string,
  context: ModuleResolutionContext
): Promise<string[]> {
  const mappings = await nearestPathMappings(access, context)
  if (!mappings) {
    return []
  }
  const targets: string[] = []
  const keys = Object.keys(mappings.paths).sort((a, b) => b.indexOf('*') - a.indexOf('*'))
  for (const key of keys) {
    const [prefix = '', suffix] = key.split('*')
    const matches =
      suffix === undefined
        ? specifier === key
        : specifier.startsWith(prefix) && specifier.endsWith(suffix)
    if (!matches) {
      continue
    }
    const captured =
      suffix === undefined ? '' : specifier.slice(prefix.length, specifier.length - suffix.length)
    for (const target of mappings.paths[key] ?? []) {
      targets.push(normalizePath(joinPath(mappings.pathsBase, target.replace('*', captured))))
    }
  }
  if (targets.length === 0 && mappings.baseUrl) {
    targets.push(normalizePath(joinPath(mappings.baseUrl, specifier)))
  }
  return targets
}

async function nearestPathMappings(
  access: ImportNavigationFileAccess,
  context: ModuleResolutionContext
): Promise<PathMappings | null> {
  for (const directory of ancestorDirectories(context)) {
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      const configPath = joinPath(directory, name)
      const mappings = await readPathMappings(access, configPath, context.rootPath, 0)
      if (mappings) {
        return mappings
      }
    }
  }
  return null
}

async function readPathMappings(
  access: ImportNavigationFileAccess,
  configPath: string,
  rootPath: string,
  depth: number
): Promise<PathMappings | null> {
  const config = parseJsonLoose(await access.readText(configPath))
  if (!config) {
    return null
  }
  const directory = dirname(configPath)
  const options = isRecord(config.compilerOptions) ? config.compilerOptions : {}
  const baseUrl =
    typeof options.baseUrl === 'string' ? normalizePath(joinPath(directory, options.baseUrl)) : null
  if (isRecord(options.paths)) {
    const paths = Object.fromEntries(
      Object.entries(options.paths).map(([key, value]) => [
        key,
        Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
      ])
    )
    return { baseUrl, paths, pathsBase: baseUrl ?? directory }
  }
  // Only path-like `extends` stay inside the project; package configs are not followed.
  const parents = (Array.isArray(config.extends) ? config.extends : [config.extends]).filter(
    (item): item is string => typeof item === 'string' && item.startsWith('.')
  )
  if (depth < MAX_CONFIG_EXTENDS) {
    for (const parent of parents) {
      const parentPath = normalizePath(joinPath(directory, parent))
      const inherited = await readPathMappings(
        access,
        parentPath.endsWith('.json') ? parentPath : `${parentPath}.json`,
        rootPath,
        depth + 1
      )
      if (inherited) {
        return baseUrl ? { ...inherited, baseUrl, pathsBase: inherited.pathsBase } : inherited
      }
    }
  }
  return baseUrl ? { baseUrl, paths: {}, pathsBase: baseUrl } : null
}

function ancestorDirectories(context: ModuleResolutionContext): string[] {
  const root = trimTrailingSeparator(context.rootPath)
  const directories: string[] = []
  let current = dirname(context.fromFilePath)
  while (current.length >= root.length && current.startsWith(root)) {
    directories.push(current)
    if (current === root) {
      break
    }
    const parent = dirname(current)
    if (parent === current) {
      break
    }
    current = parent
  }
  return directories
}

function trimTrailingSeparator(path: string): string {
  return path.length > 1 ? path.replace(/[\\/]+$/, '') : path
}

/** Collapses `.` and `..` segments, keeping the path's own separator and root. */
export function normalizePath(path: string): string {
  const separator = path.includes('\\') && !path.includes('/') ? '\\' : '/'
  const parts = path.split(/[\\/]/)
  const out: string[] = []
  for (const [index, part] of parts.entries()) {
    if (part === '.' || (part === '' && index > 0 && index < parts.length - 1)) {
      continue
    }
    if (part === '..' && out.length > 1) {
      out.pop()
      continue
    }
    out.push(part)
  }
  return out.join(separator)
}

/** JSON with comments and trailing commas, as tsconfig allows. */
export function parseJsonLoose(text: string | null): Record<string, unknown> | null {
  if (text === null) {
    return null
  }
  let stripped = ''
  let inString = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    const next = text[index + 1]
    if (inString) {
      stripped += char
      if (char === '\\' && next !== undefined) {
        stripped += next
        index += 1
      } else if (char === '"') {
        inString = false
      }
      continue
    }
    if (char === '"') {
      inString = true
      stripped += char
    } else if (char === '/' && next === '/') {
      const end = text.indexOf('\n', index)
      index = end === -1 ? text.length : end - 1
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2)
      index = end === -1 ? text.length : end + 1
    } else {
      stripped += char
    }
  }
  try {
    const value: unknown = JSON.parse(stripped.replace(/,(\s*[}\]])/g, '$1'))
    return isRecord(value) ? value : null
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
