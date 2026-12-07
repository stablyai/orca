import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { withTimeoutResult } from '../../../shared/concurrency/promise-timeout-fallback'
import { stripUnsafeDisplayCharacters } from '../../../shared/text/display-text-safety'
import { stablePathId } from './skill-discovery-classification'
import type { SkillScanRoot } from './skill-discovery-sources'
import { parseSkillMetadataJsonObject, readSkillMetadataFile } from './skill-metadata-json'
import { filterPiManifestRoots, resolveDeclaredPiSkillEntries } from './pi-package-skill-filter'
import {
  resolvePiAgentDir,
  resolvePiPackageRoot,
  type PiPackageScope
} from './pi-package-source-path'

export { resolvePiAgentDir } from './pi-package-source-path'

// A package on a hung mount must not stall native discovery, which awaits this walk first.
const PI_PACKAGE_RESOLVE_TIMEOUT_MS = 5_000

type SkillRootGroup = { labelName: string; skillRoots: string[] }

const PI_MANIFEST_RESOURCE_FIELDS = ['extensions', 'skills', 'prompts', 'themes'] as const

type ParsedPiPackageEntry = {
  source: string
  skills?: string[]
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
      entries.push({ source: raw.source.trim(), ...(skills ? { skills } : {}) })
    }
  }
  return entries
}

// Only a confirmed absence is safe; any other stat failure may hide a real settings file.
function settingsFileMayExist(pathValue: string): Promise<boolean> {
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

async function resolveSkillRootsForPackage(
  packageRoot: string,
  skillsFilter?: readonly string[],
  signal?: AbortSignal
): Promise<string[]> {
  const manifestContent = await readSkillMetadataFile(join(packageRoot, 'package.json'), signal)
  const pkg = parseSkillMetadataJsonObject(manifestContent)
  const piConfig = isRecord(pkg?.pi) ? pkg.pi : null

  const hasManifestResourceFields =
    piConfig !== null &&
    PI_MANIFEST_RESOURCE_FIELDS.some((field) => {
      const value = piConfig[field]
      return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
    })

  const manifestRoots =
    hasManifestResourceFields && piConfig
      ? Array.isArray(piConfig.skills)
        ? await resolveDeclaredPiSkillEntries(packageRoot, piConfig.skills, signal)
        : []
      : [join(packageRoot, 'skills')]

  if (skillsFilter !== undefined) {
    return filterPiManifestRoots(packageRoot, manifestRoots, skillsFilter, signal)
  }
  return manifestRoots
}

export async function discoverPiPackageSkillSources(args: {
  homeDir: string
  cwd?: string
  env?: NodeJS.ProcessEnv
  skipUserSettings?: boolean
  /** Delete protection needs every package skill, including ones a settings filter hides from the picker. */
  ignoreSkillFilters?: boolean
  /** Throw when a settings file exists but cannot be read or parsed, so delete can fail closed. */
  failOnUnreadableSettings?: boolean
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

  const contents = await Promise.all(
    settingsTargets.map((target) => readSkillMetadataFile(target.path, args.signal))
  )
  const settingsObjects = await Promise.all(
    settingsTargets.map(async (target, index) => {
      const settings = parseSkillMetadataJsonObject(contents[index])
      if (
        !settings &&
        args.failOnUnreadableSettings &&
        (contents[index] !== null || (await settingsFileMayExist(target.path)))
      ) {
        throw new Error(`Unreadable Pi settings: ${target.path}`)
      }
      return settings
    })
  )

  const resolvedPackages = new Map<
    string,
    {
      packageRoot: string
      fallbackPackageRoot?: string
      labelName: string
      skillsFilter?: string[]
    }
  >()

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
      if (entry.skills && entry.skills.length === 0 && !args.ignoreSkillFilters) {
        resolvedPackages.delete(resolved.packageKey)
        continue
      }
      const existing = resolvedPackages.get(resolved.packageKey)
      const fallbackPackageRoot =
        scope === 'project' && existing && existing.packageRoot !== resolved.packageRoot
          ? existing.packageRoot
          : existing?.fallbackPackageRoot
      resolvedPackages.set(resolved.packageKey, {
        ...resolved,
        ...(fallbackPackageRoot ? { fallbackPackageRoot } : {}),
        ...(entry.skills ? { skillsFilter: entry.skills } : {})
      })
    }
  }

  async function resolvePackageSkillRoots(pkg: {
    packageRoot: string
    fallbackPackageRoot?: string
    labelName: string
    skillsFilter?: string[]
  }): Promise<SkillRootGroup> {
    let activePackageRoot = pkg.packageRoot
    if (args.isPathBlocked && (await args.isPathBlocked(activePackageRoot))) {
      args.unavailableOut?.push(makePiPackageRoot(activePackageRoot, pkg.labelName))
      return { labelName: pkg.labelName, skillRoots: [] }
    }
    if (pkg.fallbackPackageRoot) {
      const exists = await stat(activePackageRoot).then(
        (info) => info.isDirectory(),
        () => false
      )
      if (!exists) {
        activePackageRoot = pkg.fallbackPackageRoot
        if (args.isPathBlocked && (await args.isPathBlocked(activePackageRoot))) {
          args.unavailableOut?.push(makePiPackageRoot(activePackageRoot, pkg.labelName))
          return { labelName: pkg.labelName, skillRoots: [] }
        }
      }
    }
    return {
      labelName: pkg.labelName,
      skillRoots: await resolveSkillRootsForPackage(
        activePackageRoot,
        args.ignoreSkillFilters ? undefined : pkg.skillsFilter,
        args.signal
      )
    }
  }

  const skillRootGroups = await Promise.all(
    [...resolvedPackages.values()].map(async (pkg) => {
      const bounded = await withTimeoutResult<SkillRootGroup>(
        resolvePackageSkillRoots(pkg),
        PI_PACKAGE_RESOLVE_TIMEOUT_MS
      )
      args.signal?.throwIfAborted()
      if (bounded.ok) {
        return bounded.value
      }
      args.unavailableOut?.push(makePiPackageRoot(pkg.packageRoot, pkg.labelName))
      if (pkg.fallbackPackageRoot) {
        args.unavailableOut?.push(makePiPackageRoot(pkg.fallbackPackageRoot, pkg.labelName))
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
