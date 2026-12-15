import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withTimeoutResult } from '../../../shared/concurrency/promise-timeout-fallback'
import { stripUnsafeDisplayCharacters } from '../../../shared/text/display-text-safety'
import { stablePathId } from './skill-discovery-classification'
import type { SkillScanRoot } from './skill-discovery-sources'
import { parseSkillMetadataJsonObject, readSkillMetadataFile } from './skill-metadata-json'
import { selectPiPackageSkillRoots, type PiPackageManifestSkills } from './pi-package-skill-filter'
import {
  resolvePiAgentDir,
  resolvePiPackageRoot,
  type PiPackageScope
} from './pi-package-source-path'

export { resolvePiAgentDir } from './pi-package-source-path'

// A package on a hung mount must not stall native discovery, which awaits this walk first.
const PI_PACKAGE_RESOLVE_TIMEOUT_MS = 5_000
// Settings gate every package, so a hung mount there must not hold ordinary roots past the picker's wait.
const PI_SETTINGS_READ_TIMEOUT_MS = 2_000

type SkillRootGroup = { labelName: string; skillRoots: string[] }

const PI_MANIFEST_RESOURCE_FIELDS = ['extensions', 'skills', 'prompts', 'themes'] as const

type ParsedPiPackageEntry = {
  source: string
  /** Object form: Pi then reads an omitted `skills` as its default, not the manifest's resource gate. */
  objectForm?: true
  skills?: string[]
  autoload?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parsePackageEntries(settings: Record<string, unknown> | null): ParsedPiPackageEntry[] {
  if (!settings || !Array.isArray(settings.packages)) {
    return []
  }
  const entries: ParsedPiPackageEntry[] = []
  for (const raw of settings.packages) {
    if (typeof raw === 'string' && raw.trim()) {
      entries.push({ source: raw.trim() })
      continue
    }
    if (isRecord(raw)) {
      if (typeof raw.source !== 'string' || !raw.source.trim()) {
        continue
      }
      const skills =
        Array.isArray(raw.skills) && raw.skills.every((item) => typeof item === 'string')
          ? raw.skills
          : undefined
      entries.push({
        source: raw.source.trim(),
        objectForm: true,
        ...(skills ? { skills } : {}),
        ...(raw.autoload === false ? { autoload: false } : {})
      })
    }
  }
  return entries
}

// Only a confirmed absence is safe; any other stat failure may hide a real file.
function fileMayExist(pathValue: string): Promise<boolean> {
  return stat(pathValue).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== 'ENOENT' && error.code !== 'ENOTDIR'
  )
}

const makePiPackageRoot = (pathValue: string, labelName: string): SkillScanRoot => ({
  id: `pi-package-${stablePathId(pathValue)}`,
  label: `Pi package ${stripUnsafeDisplayCharacters(labelName).slice(0, 80) || 'package'}`,
  path: pathValue,
  sourceKind: 'plugin',
  providers: ['agent-skills'],
  owner: 'pi'
})

async function readPiPackageManifest(
  packageRoot: string,
  protect: boolean,
  signal?: AbortSignal
): Promise<PiPackageManifestSkills> {
  const manifestPath = join(packageRoot, 'package.json')
  const content = await readSkillMetadataFile(manifestPath, signal)
  const pkg = parseSkillMetadataJsonObject(content)
  // Pi reads a broken manifest as absent, but delete cannot prove which folders it would claim.
  if (!pkg && protect && (content !== null || (await fileMayExist(manifestPath)))) {
    throw new Error(`Unreadable Pi package manifest: ${manifestPath}`)
  }
  const piConfig = isRecord(pkg?.pi) ? pkg.pi : null
  if (!piConfig) {
    return { hasResourceFields: false }
  }
  const isStringList = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every((entry) => typeof entry === 'string')
  return {
    hasResourceFields: PI_MANIFEST_RESOURCE_FIELDS.some((field) => isStringList(piConfig[field])),
    ...(isStringList(piConfig.skills) ? { skills: piConfig.skills } : {})
  }
}

export async function discoverPiPackageSkillSources(args: {
  homeDir: string
  cwd?: string
  env?: NodeJS.ProcessEnv
  skipUserSettings?: boolean
  /**
   * Delete protection: every folder a package may own, ignoring settings filters and covering both
   * installed copies; throws when settings or a manifest exist but cannot be read, so delete fails closed.
   */
  forDeleteProtection?: boolean
  isPathBlocked?: (path: string) => Promise<boolean>
  unavailableOut?: SkillScanRoot[]
  signal?: AbortSignal
}): Promise<SkillScanRoot[]> {
  const piAgentDir = resolvePiAgentDir({ homeDir: args.homeDir, env: args.env })
  const settingsTargets: { scope: PiPackageScope; path: string }[] = []
  if (!args.skipUserSettings) {
    settingsTargets.push({ scope: 'user', path: join(piAgentDir, 'settings.json') })
  }
  if (args.cwd) {
    settingsTargets.push({ scope: 'project', path: join(args.cwd, '.pi', 'settings.json') })
  }

  const protect = args.forDeleteProtection === true
  const settingsObjects = await Promise.all(
    settingsTargets.map(async (target) => {
      const bounded = await withTimeoutResult(
        (async () => {
          const content = await readSkillMetadataFile(target.path, args.signal)
          const settings = parseSkillMetadataJsonObject(content)
          return {
            settings,
            unreadable:
              protect && !settings && (content !== null || (await fileMayExist(target.path)))
          }
        })(),
        PI_SETTINGS_READ_TIMEOUT_MS
      )
      args.signal?.throwIfAborted()
      if (protect && (!bounded.ok || bounded.value.unreadable)) {
        throw new Error(`Unreadable Pi settings: ${target.path}`)
      }
      if (!bounded.ok) {
        // A hung settings read hides every package it lists, so the picker shows them as unknown.
        args.unavailableOut?.push(makePiPackageRoot(dirname(target.path), 'settings'))
        return null
      }
      return bounded.value.settings
    })
  )

  type ResolvedPiPackage = {
    packageRoot: string
    fallbackPackageRoot?: string
    /** A project copy Pi skips for a delta entry; delete still guards it. */
    deltaCopyRoot?: string
    labelName: string
    objectForm?: true
    skillsFilter?: string[]
    delta?: string[]
  }
  const resolvedPackages = new Map<string, ResolvedPiPackage>()

  for (let index = 0; index < settingsTargets.length; index++) {
    const scope = settingsTargets[index].scope
    const entries = parsePackageEntries(settingsObjects[index])
    for (const entry of entries) {
      const resolved = resolvePiPackageRoot({
        source: entry.source,
        scope,
        piAgentDir,
        homeDir: args.homeDir,
        cwd: args.cwd
      })
      if (!resolved) {
        continue
      }
      const existing = resolvedPackages.get(resolved.packageKey)
      // `autoload: false` enables only what its patterns name; in a project it layers over the user's copy.
      if (entry.autoload === false) {
        if (scope === 'project' && existing) {
          existing.delta = [...(existing.delta ?? []), ...(entry.skills ?? [])]
          if (existing.packageRoot !== resolved.packageRoot) {
            existing.deltaCopyRoot = resolved.packageRoot
          }
        } else {
          resolvedPackages.set(resolved.packageKey, {
            ...resolved,
            skillsFilter: [],
            delta: entry.skills ?? []
          })
        }
        continue
      }
      const fallbackPackageRoot =
        scope === 'project' && existing && existing.packageRoot !== resolved.packageRoot
          ? existing.packageRoot
          : existing?.fallbackPackageRoot
      resolvedPackages.set(resolved.packageKey, {
        ...resolved,
        ...(fallbackPackageRoot ? { fallbackPackageRoot } : {}),
        ...(entry.objectForm ? { objectForm: true } : {}),
        ...(entry.skills ? { skillsFilter: entry.skills } : {})
      })
    }
  }

  const isPackageDir = (pathValue: string): Promise<boolean> =>
    stat(pathValue).then(
      (info) => info.isDirectory(),
      () => false
    )

  async function rootsForCopy(packageRoot: string, pkg: ResolvedPiPackage): Promise<string[]> {
    if (args.isPathBlocked && (await args.isPathBlocked(packageRoot))) {
      args.unavailableOut?.push(makePiPackageRoot(packageRoot, pkg.labelName))
      return []
    }
    const read = await readPiPackageManifest(packageRoot, protect, args.signal)
    // Pi's collectDefaultResources: a filtered package falls back to `skills/` unless pi.skills is set.
    const manifest =
      pkg.objectForm && pkg.skillsFilter === undefined
        ? { ...read, hasResourceFields: read.skills !== undefined }
        : read
    return selectPiPackageSkillRoots({
      packageRoot,
      manifest,
      ...(protect ? { protect } : { filter: pkg.skillsFilter, delta: pkg.delta }),
      signal: args.signal
    })
  }

  async function resolvePackageSkillRoots(pkg: ResolvedPiPackage): Promise<SkillRootGroup> {
    // Delete guards both copies: the picker's winner says nothing about which one a path sits in.
    const copies = protect
      ? [pkg.packageRoot, pkg.fallbackPackageRoot, pkg.deltaCopyRoot].filter(
          (root): root is string => root !== undefined
        )
      : [
          pkg.fallbackPackageRoot && !(await isPackageDir(pkg.packageRoot))
            ? pkg.fallbackPackageRoot
            : pkg.packageRoot
        ]
    const groups = await Promise.all(copies.map((copy) => rootsForCopy(copy, pkg)))
    return { labelName: pkg.labelName, skillRoots: groups.flat() }
  }

  const skillRootGroups = await Promise.all(
    [...resolvedPackages.values()].map(async (pkg) => {
      // Timeouts, unreadable manifests and walks over budget all leave the package unverified.
      const bounded = await withTimeoutResult<SkillRootGroup>(
        resolvePackageSkillRoots(pkg),
        PI_PACKAGE_RESOLVE_TIMEOUT_MS
      )
      args.signal?.throwIfAborted()
      if (bounded.ok) {
        return bounded.value
      }
      // Links below the root may own skills anywhere, so the lexical root alone cannot guard them.
      if (protect) {
        throw new Error(`Unverified Pi package: ${pkg.packageRoot}`)
      }
      args.unavailableOut?.push(makePiPackageRoot(pkg.packageRoot, pkg.labelName))
      for (const copy of [pkg.fallbackPackageRoot, pkg.deltaCopyRoot]) {
        if (copy) {
          args.unavailableOut?.push(makePiPackageRoot(copy, pkg.labelName))
        }
      }
      return { labelName: pkg.labelName, skillRoots: [] }
    })
  )
  const roots = new Map<string, SkillScanRoot>()
  for (const group of skillRootGroups) {
    for (const skillRootPath of group.skillRoots) {
      if (roots.has(skillRootPath)) {
        continue
      }
      roots.set(skillRootPath, makePiPackageRoot(skillRootPath, group.labelName))
    }
  }

  return [...roots.values()]
}
