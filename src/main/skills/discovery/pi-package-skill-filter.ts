import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import {
  matchGlobSegment,
  matchesPiSkillGlob,
  matchesPiSkillPattern,
  normalizePiSkillPattern,
  PI_MANIFEST_GLOB_NOCASE
} from './pi-package-skill-glob'
import { inspectPiSkillDir, isPathWithinPackageRoot } from './pi-package-source-path'

// Pi walks package trees without limits; these bound a hostile tree so it reads as incomplete, not empty.
const MAX_PI_PACKAGE_WALK_DIRS = 4_096
const MAX_PI_PACKAGE_WALK_DEPTH = 32

export class PiPackageScanIncompleteError extends Error {}

type Listing = { realPath: string; hasSkillFile: boolean; childDirs: string[] }
type Walk = { listings: Map<string, Promise<Listing>>; signal?: AbortSignal }

const hasGlobMeta = (pattern: string): boolean => /[*?[\]]/.test(pattern)
const isOverridePattern = (pattern: string): boolean => /^[!+-]/.test(pattern)
// Pi's walks skip dot entries and node_modules.
const isWalkedDir = (dirPath: string): boolean => {
  const name = basename(dirPath)
  return !name.startsWith('.') && name !== 'node_modules'
}
const toPosix = (value: string): string => value.replace(/\\/g, '/')

function listDir(walk: Walk, dirPath: string): Promise<Listing> {
  let listing = walk.listings.get(dirPath)
  if (!listing) {
    if (walk.listings.size >= MAX_PI_PACKAGE_WALK_DIRS) {
      throw new PiPackageScanIncompleteError(dirPath)
    }
    listing = Promise.all([
      realpath(dirPath).catch(() => dirPath),
      inspectPiSkillDir(dirPath, walk.signal)
    ]).then(([realPath, inspected]) => ({ realPath, ...inspected }))
    walk.listings.set(dirPath, listing)
  }
  return listing
}

/** Skill folders under `dirPath` as Pi's collectSkillEntries finds them: a SKILL.md folder is a leaf. */
async function collectSkillDirs(
  walk: Walk,
  dirPath: string,
  ancestors: ReadonlySet<string> = new Set()
): Promise<string[]> {
  const { realPath, hasSkillFile, childDirs } = await listDir(walk, dirPath)
  if (ancestors.has(realPath)) {
    return []
  }
  if (hasSkillFile) {
    return [dirPath]
  }
  if (ancestors.size >= MAX_PI_PACKAGE_WALK_DEPTH) {
    throw new PiPackageScanIncompleteError(dirPath)
  }
  const chain = new Set(ancestors).add(realPath)
  const nested = await Promise.all(
    childDirs.filter(isWalkedDir).map((child) => collectSkillDirs(walk, child, chain))
  )
  return nested.flat()
}

/** Folders a manifest glob matches, plus folders whose SKILL.md it matches. */
async function expandGlobEntry(
  walk: Walk,
  packageRoot: string,
  pattern: string
): Promise<{ dirs: string[]; skillDirs: string[] }> {
  const clean = normalizePiSkillPattern(pattern)
  const metaIndex = clean.search(/[*?[\]]/)
  const lastSlash = clean.slice(0, metaIndex).lastIndexOf('/')
  const staticPrefix = lastSlash !== -1 ? clean.slice(0, lastSlash) : ''
  const searchBase = staticPrefix ? resolve(packageRoot, staticPrefix) : packageRoot
  const result: { dirs: string[]; skillDirs: string[] } = { dirs: [], skillDirs: [] }
  if (!isPathWithinPackageRoot(packageRoot, searchBase)) {
    return result
  }
  const remaining = clean.slice(staticPrefix ? staticPrefix.length + 1 : 0).split('/')
  const finite = !remaining.includes('**')
  const maxDepth = finite ? remaining.length : MAX_PI_PACKAGE_WALK_DEPTH
  const fold = (value: string): string => (PI_MANIFEST_GLOB_NOCASE ? value.toLowerCase() : value)
  // A finite glob names each level, so children that cannot match never spend the walk budget.
  const mayMatchAt = (depth: number, child: string): boolean =>
    !finite || matchGlobSegment(fold(remaining[depth]), fold(basename(child)))
  const visit = async (dirPath: string, ancestors: ReadonlySet<string>): Promise<void> => {
    const { realPath, hasSkillFile, childDirs } = await listDir(walk, dirPath)
    if (ancestors.has(realPath)) {
      return
    }
    const rel = toPosix(relative(packageRoot, dirPath))
    if (rel && matchesPiSkillGlob(clean, rel, PI_MANIFEST_GLOB_NOCASE)) {
      result.dirs.push(dirPath)
    }
    if (
      hasSkillFile &&
      matchesPiSkillGlob(clean, rel ? `${rel}/SKILL.md` : 'SKILL.md', PI_MANIFEST_GLOB_NOCASE)
    ) {
      result.skillDirs.push(dirPath)
    }
    if (ancestors.size >= maxDepth) {
      if (maxDepth === MAX_PI_PACKAGE_WALK_DEPTH && childDirs.some(isWalkedDir)) {
        throw new PiPackageScanIncompleteError(dirPath)
      }
      return
    }
    const chain = new Set(ancestors).add(realPath)
    const children = childDirs.filter(
      (child) => isWalkedDir(child) && mayMatchAt(ancestors.size, child)
    )
    await Promise.all(children.map((child) => visit(child, chain)))
  }
  await visit(searchBase, new Set())
  return result
}

async function resolveExactEntry(packageRoot: string, entry: string): Promise<string | null> {
  const resolved = resolve(packageRoot, normalizePiSkillPattern(entry))
  if (!isPathWithinPackageRoot(packageRoot, resolved)) {
    return null
  }
  if (basename(resolved).toLowerCase() !== 'skill.md') {
    return resolved
  }
  const isFile = await stat(resolved).then(
    (info) => info.isFile(),
    () => false
  )
  return isFile ? dirname(resolved) : null
}

/** Folders the manifest's own entries name, for the native walker to scan whole. */
async function manifestEntryRoots(
  walk: Walk,
  packageRoot: string,
  entries: readonly string[]
): Promise<string[]> {
  const roots = await Promise.all(
    entries
      .filter((entry) => !isOverridePattern(entry))
      .map(async (entry) => {
        if (!hasGlobMeta(entry)) {
          const exact = await resolveExactEntry(packageRoot, entry)
          return exact ? [exact] : []
        }
        const { dirs, skillDirs } = await expandGlobEntry(walk, packageRoot, entry)
        return [...dirs, ...skillDirs]
      })
  )
  return roots.flat()
}

async function manifestEntrySkillDirs(
  walk: Walk,
  packageRoot: string,
  entries: readonly string[]
): Promise<string[]> {
  const groups = await Promise.all(
    entries
      .filter((entry) => !isOverridePattern(entry))
      .map(async (entry) => {
        if (!hasGlobMeta(entry)) {
          const exact = await resolveExactEntry(packageRoot, entry)
          return exact ? collectSkillDirs(walk, exact) : []
        }
        const { dirs, skillDirs } = await expandGlobEntry(walk, packageRoot, entry)
        const nested = await Promise.all(dirs.map((dir) => collectSkillDirs(walk, dir)))
        return [...skillDirs, ...nested.flat()]
      })
  )
  return [...new Set(groups.flat())]
}

function matchesAnyPattern(packageRoot: string, skillDir: string, patterns: string[]): boolean {
  return matchesPiSkillPattern(
    {
      rel: toPosix(relative(packageRoot, skillDir)),
      absolute: toPosix(skillDir),
      name: basename(skillDir)
    },
    patterns
  )
}

// Pi's +path and -path name one skill exactly: its folder or its SKILL.md.
function matchesAnyExactPattern(
  packageRoot: string,
  skillDir: string,
  patterns: string[]
): boolean {
  const rel = toPosix(relative(packageRoot, skillDir))
  const absolute = toPosix(skillDir)
  return patterns.some((pattern) => {
    const clean = normalizePiSkillPattern(pattern)
    return [rel, rel ? `${rel}/SKILL.md` : 'SKILL.md', absolute, `${absolute}/SKILL.md`].includes(
      clean
    )
  })
}

/** Pi's applyPatterns over skill folders. */
function applyPatterns(
  packageRoot: string,
  allDirs: readonly string[],
  patterns: readonly string[]
): Set<string> {
  const pick = (prefix: string): string[] =>
    patterns.filter((p) => p.startsWith(prefix)).map((p) => p.slice(1).trim())
  const includes = patterns.filter((p) => !isOverridePattern(p))
  const excludes = pick('!')
  const forceIncludes = pick('+')
  const forceExcludes = pick('-')
  const result = new Set(
    allDirs.filter(
      (dir) =>
        (includes.length === 0 || matchesAnyPattern(packageRoot, dir, includes)) &&
        !(excludes.length > 0 && matchesAnyPattern(packageRoot, dir, excludes))
    )
  )
  for (const dir of allDirs) {
    if (matchesAnyExactPattern(packageRoot, dir, forceIncludes)) {
      result.add(dir)
    }
  }
  for (const dir of allDirs) {
    if (matchesAnyExactPattern(packageRoot, dir, forceExcludes)) {
      result.delete(dir)
    }
  }
  return result
}

/** Pi's applyAutoloadDisabledPatterns: the last pattern naming a skill decides it. */
function applyDeltaPatterns(
  packageRoot: string,
  allDirs: readonly string[],
  patterns: readonly string[]
): Map<string, boolean> {
  const result = new Map<string, boolean>()
  for (const pattern of patterns) {
    const target = isOverridePattern(pattern) ? pattern.slice(1).trim() : pattern
    const exact = pattern.startsWith('+') || pattern.startsWith('-')
    for (const dir of allDirs) {
      if (
        exact
          ? matchesAnyExactPattern(packageRoot, dir, [target])
          : matchesAnyPattern(packageRoot, dir, [target])
      ) {
        result.set(dir, !pattern.startsWith('-') && !pattern.startsWith('!'))
      }
    }
  }
  return result
}

export type PiPackageManifestSkills = {
  /** The manifest declares any Pi resource, so its skills come only from `pi.skills`. */
  hasResourceFields: boolean
  skills?: readonly string[]
}

/**
 * Scan roots for one installed Pi package. `protect` returns every folder the package may own, for
 * delete protection; otherwise the roots hold exactly the skills Pi enables.
 */
export async function selectPiPackageSkillRoots(args: {
  packageRoot: string
  manifest: PiPackageManifestSkills
  /** Settings `skills` patterns; an empty list enables none. */
  filter?: readonly string[]
  /** Project `autoload: false` patterns layered over the selection. */
  delta?: readonly string[]
  protect?: boolean
  signal?: AbortSignal
}): Promise<string[]> {
  const { packageRoot, manifest, filter, delta } = args
  const walk: Walk = { listings: new Map(), signal: args.signal }
  const conventionDir = join(packageRoot, 'skills')
  const declared = manifest.skills?.length ? manifest.skills : undefined
  if (args.protect) {
    const roots = declared ? await manifestEntryRoots(walk, packageRoot, declared) : [conventionDir]
    // A linked skill folder resolves outside its package root, so each one the walk reaches is guarded too.
    const skillDirs = await Promise.all(roots.map((root) => collectSkillDirs(walk, root)))
    return [...new Set([...roots, ...skillDirs.flat()])]
  }
  const plainManifest = !declared || declared.every((e) => !isOverridePattern(e) && !hasGlobMeta(e))
  if (filter === undefined && !delta?.length && plainManifest) {
    if (!manifest.hasResourceFields) {
      return [conventionDir]
    }
    return declared ? manifestEntryRoots(walk, packageRoot, declared) : []
  }

  // Pi falls back to the conventional folder per resource type once settings filter the package.
  const filterableDirs = async (): Promise<string[]> =>
    declared
      ? [
          ...applyPatterns(
            packageRoot,
            await manifestEntrySkillDirs(walk, packageRoot, declared),
            declared.filter(isOverridePattern)
          )
        ]
      : collectSkillDirs(walk, conventionDir)
  let enabled: Set<string>
  if (filter !== undefined) {
    enabled =
      filter.length === 0 ? new Set() : applyPatterns(packageRoot, await filterableDirs(), filter)
  } else if (manifest.hasResourceFields) {
    enabled = new Set(declared ? await filterableDirs() : [])
  } else {
    enabled = new Set(await collectSkillDirs(walk, conventionDir))
  }
  if (delta?.length) {
    for (const [dir, on] of applyDeltaPatterns(packageRoot, await filterableDirs(), delta)) {
      if (on) {
        enabled.add(dir)
      } else {
        enabled.delete(dir)
      }
    }
  }
  return [...enabled]
}
