import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, relative, sep } from 'node:path'
import type { Repo } from '#shared/repository/repo-types'
import type {
  DiscoveredSkill,
  SkillDiscoveryResult,
  SkillDiscoverySource,
  SkillSourceKind
} from '#shared/skills/discovery/skills'
import { claudeSyncedCopyKey, mergeClaudeSyncedCopies } from './claude-synced-skill-copies'
import {
  claudeSyncedSkillFolder,
  identicalSyncedFolderKeys,
  type ClaudeSyncedSkillFolder
} from './claude-synced-skill-folders'
import { buildSkillDiscoverySources, type SkillScanRoot } from './skill-discovery-sources'
import { readTaskFolderMemberRepoPaths } from './task-folder-skill-discovery'
import { resolveRelocatedHomes } from './skill-relocated-home-roots'
import {
  sortDiscoveredSkills,
  sortSkillDiscoverySources,
  sourceKindForSkill,
  sourceLabelForSkill,
  stablePathId
} from './skill-discovery-classification'
import { rootMayContainSourceKind } from './skill-discovery-source-filter'
import {
  splitStoppedWslDistroRoots,
  stoppedPluginMetadataDirs,
  stoppedPluginRoot,
  stoppedRootReader,
  unavailableSkillSource,
  type StoppedWslRootsReadScope
} from './skill-discovery-stopped-wsl-roots'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { buildRemoteRepoSkillSources } from './skill-remote-repo-sources'
import { discoverPluginSkillSources } from './plugin-skill-sources'
import { resolveClaudeConfigDir } from './claude-plugin-skill-sources'
import { resolveEnvironmentSkillProviderRoots } from '../providers/skill-provider-runtime-roots'
import { findSkillFiles } from './skill-root-file-walk'
import { loadableSkillFolders, skillFoldersCopy } from './skill-loadable-folders'
import { skillRootExists } from './skill-root-unreadable'
import { runSkillCandidateTasks } from '../filesystem/skill-candidate-concurrency'
import {
  isSkillRootUnavailableError,
  SkillScanCoalescer,
  type SkillScanOutcome
} from './skill-scan-coalescer'
import type { SkillProviderRootOverrides } from '../providers/skill-provider-destinations'
import { skillDirectoryMaxDepth } from '#shared/skills/discovery/skill-discovery-depth'
import { withoutBundledSkillCompatibilityCopies } from './bundled-skill-discovery-name'
import { readSharedSkillSummary, type SkillSummaryReads } from './skill-summary-shared-reads'
import {
  bundledSkillNames,
  requestedBundledSkillName
} from '#shared/skills/bundled/bundled-skill-names'

// Share fixed home-root scans across workspace panes to bound repeated filesystem walks.
export const SKILL_ROOT_SCAN_TTL_MS = 10_000
// A scan builds 26 fixed roots (+1 per relocated home others read) + 17/repo + cwd/plugin roots; the cache must hold whole scans or evict itself. Beyond capacity LRU degrades to repeated repo walks.
const MAX_CACHED_SKILL_ROOTS = 1_024
// Cap logged root ids as repos grow; hashed ids avoid exposing names and paths.
export const MAX_LOGGED_ROOT_IDS = 12
// Unavailable roots are unknown, not empty; retain last answers briefly without pinning permanently dead roots.
export const LAST_KNOWN_ROOT_SCAN_RETENTION_MS = 5 * 60_000

type RootScan = { exists: boolean; skills: ScannedSkill[]; unavailable?: boolean }

const rootScans = new SkillScanCoalescer<RootScan>(MAX_CACHED_SKILL_ROOTS)
const lastKnownRootScans = new Map<string, { skills: ScannedSkill[]; recordedAt: number }>()

/** Invalidate after skill mutations. */
export function clearSkillRootScanCache(): void {
  rootScans.clear()
  // Mutation invalidates retained pre-mutation answers too.
  lastKnownRootScans.clear()
}

function recordLastKnownRootScan(key: string, scan: RootScan): void {
  if (!scan.exists) {
    // Confirmed absence invalidates retained skills or a later stall would resurrect deleted entries.
    lastKnownRootScans.delete(key)
    return
  }
  // Reinsert to refresh LRU recency.
  lastKnownRootScans.delete(key)
  lastKnownRootScans.set(key, { skills: scan.skills, recordedAt: Date.now() })
  while (lastKnownRootScans.size > MAX_CACHED_SKILL_ROOTS) {
    const oldestKey = lastKnownRootScans.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    lastKnownRootScans.delete(oldestKey)
  }
}

function readLastKnownRootScan(key: string): ScannedSkill[] {
  const retained = lastKnownRootScans.get(key)
  if (!retained) {
    return []
  }
  if (Date.now() - retained.recordedAt > LAST_KNOWN_ROOT_SCAN_RETENTION_MS) {
    lastKnownRootScans.delete(key)
    return []
  }
  return retained.skills
}

type ScannedSkill = DiscoveredSkill & {
  canonicalSkillFilePath: string
  skillFolders: NonNullable<DiscoveredSkill['skillFolders']>
  syncedFolder?: ClaudeSyncedSkillFolder
}

async function scanRoot(
  root: SkillScanRoot,
  signal: AbortSignal,
  rejectUnreadableRoot: boolean,
  summaryReads: SkillSummaryReads
): Promise<ScannedSkill[]> {
  const maxDepth = skillDirectoryMaxDepth(root.sourceKind)
  const repeatedFolders = new Map<string, string[]>()
  const skillFiles = await findSkillFiles(root.path, maxDepth, signal, {
    rejectUnreadableRoot,
    onRepeatedSkillFolder: (dirPath, listedDirPath) => {
      repeatedFolders.set(listedDirPath, [...(repeatedFolders.get(listedDirPath) ?? []), dirPath])
    }
  })
  const loadable = loadableSkillFolders(
    root.path,
    [...skillFiles.map((path) => dirname(path)), ...[...repeatedFolders.values()].flat()],
    { relative, sep }
  )
  // Bound per-package metadata fan-out so one large root cannot occupy every core.
  const skills = await runSkillCandidateTasks(
    skillFiles.map((skillFilePath) => async (): Promise<ScannedSkill | null> => {
      // Abandoned walks must stop queued realpath/stat/read work too.
      signal.throwIfAborted()
      // Canonicalize on the scanning host so symlinked roots cannot duplicate picker rows.
      const canonicalSkillFilePath = await realpath(skillFilePath).catch(() => skillFilePath)
      const directoryPath = dirname(skillFilePath)
      const summary = await readSharedSkillSummary(
        summaryReads,
        canonicalSkillFilePath,
        skillFilePath
      )
      if (!summary) {
        return null
      }
      const sourceKind = sourceKindForSkill(root, skillFilePath, { relative, sep })
      const skill = {
        id: stablePathId(canonicalSkillFilePath),
        name: summary.name ?? basename(directoryPath),
        ...(summary.name && !summary.nameFromHeading ? {} : { unnamed: true as const }),
        ...(summary.bundledName ? { bundledName: summary.bundledName } : {}),
        description: summary.description,
        // Copy shared root tags before merges so siblings cannot mutate one another.
        providers: [...root.providers],
        sourceKind,
        sourceLabel: sourceLabelForSkill(root, sourceKind),
        ...(root.pluginName ? { pluginName: root.pluginName } : {}),
        rootPath: root.path,
        directoryPath,
        skillFilePath,
        installed: true,
        updatedAt: summary.updatedAt,
        skillFolders: [directoryPath, ...(repeatedFolders.get(directoryPath) ?? [])]
          .filter((path) => loadable.has(path))
          .map((path) => ({ rootPath: root.path, name: basename(path) })),
        canonicalSkillFilePath
      } satisfies ScannedSkill
      const copyKey = claudeSyncedCopyKey(skill, summary.markdown)
      return copyKey
        ? { ...skill, syncedFolder: claudeSyncedSkillFolder(copyKey, directoryPath) }
        : skill
    })
  )
  return skills.filter((skill): skill is ScannedSkill => skill !== null)
}

// A path can belong to home and repo roots with different depth; key by sourceKind too.
function rootScanKey(root: SkillScanRoot): string {
  return `${root.sourceKind}\0${root.path}`
}

async function scanRootShared(
  root: SkillScanRoot,
  refresh: boolean,
  summaryReads: SkillSummaryReads
): Promise<SkillScanOutcome<RootScan>> {
  const key = rootScanKey(root)
  try {
    const outcome = await rootScans.run(
      key,
      { ttlMs: SKILL_ROOT_SCAN_TTL_MS, refresh },
      async (signal) => {
        // Why: only a root still serving retained skills reads strictly, so a permanently unreadable root cannot leave install checks unverifiable.
        const strict = readLastKnownRootScan(key).length > 0
        const exists = await skillRootExists(root.path, strict)
        return { exists, skills: exists ? await scanRoot(root, signal, strict, summaryReads) : [] }
      }
    )
    recordLastKnownRootScan(key, outcome.value)
    return outcome
  } catch (error) {
    if (!isSkillRootUnavailableError(error)) {
      throw error
    }
    // One unavailable root must not fail healthy roots. Serve its last answer with explicit uncertainty; an empty list would falsely imply uninstall.
    return {
      value: { exists: true, skills: readLastKnownRootScan(key), unavailable: true },
      cached: false
    }
  }
}

function mergeScannedSkill(
  seen: Map<string, DiscoveredSkill>,
  syncedFolders: Map<string, ClaudeSyncedSkillFolder>,
  skill: ScannedSkill
): void {
  // Deduplicate canonical files but retain every contributing root for per-agent visibility.
  const existing = seen.get(skill.canonicalSkillFilePath)
  if (!existing) {
    const { canonicalSkillFilePath, syncedFolder, ...publicSkill } = skill
    if (syncedFolder) {
      syncedFolders.set(canonicalSkillFilePath, syncedFolder)
    }
    // Cached scan objects are shared; copy their arrays into each caller's result.
    seen.set(canonicalSkillFilePath, {
      ...publicSkill,
      providers: [...publicSkill.providers],
      rootPaths: [skill.rootPath],
      skillFolders: [...skill.skillFolders]
    })
    return
  }
  if (existing.rootPaths && !existing.rootPaths.includes(skill.rootPath)) {
    existing.rootPaths.push(skill.rootPath)
  }
  existing.skillFolders?.push(...skill.skillFolders)
  if (
    basename(skill.directoryPath) === skill.name &&
    bundledSkillNames(existing.name).slice(1).includes(basename(existing.directoryPath))
  ) {
    existing.directoryPath = skill.directoryPath
    existing.skillFilePath = skill.skillFilePath
  }
  // Merge all provider tags for visibility, using a fresh array so cached roots and sibling skills stay unchanged.
  const mergedProviders = [...existing.providers]
  for (const provider of skill.providers) {
    if (!mergedProviders.includes(provider)) {
      mergedProviders.push(provider)
    }
  }
  existing.providers = mergedProviders
}

export async function discoverSkills(args: {
  signal?: AbortSignal
  repos?: Repo[]
  homeDir?: string
  cwd?: string
  includeCwd?: boolean
  providerRootOverrides?: SkillProviderRootOverrides
  linkedSkillsFolder?: string
  refresh?: boolean
  names?: string[]
  sourceKinds?: SkillSourceKind[]
  /**
   * A user act (Share) may read stopped WSL distros' folders: 'all', those on named distros, or only
   * the roots holding these skill directories. Every other stopped root is reported unavailable, so
   * its distro stays down.
   */
  readStoppedWslRootsFor?: StoppedWslRootsReadScope
}): Promise<SkillDiscoveryResult> {
  args.signal?.throwIfAborted()
  const startedAt = Date.now()
  const homeDir = args.homeDir ?? homedir()
  const refresh = args.refresh === true
  const includePlugins = !args.sourceKinds?.length || args.sourceKinds.includes('plugin')
  // Project/local plugin installs belong to explicit workspaces; global user plugins still scan without cwd.
  const pluginCwd = args.cwd && args.includeCwd !== false && includePlugins ? args.cwd : undefined
  const gateStopped = args.readStoppedWslRootsFor !== 'all'
  const mayReadStopped = stoppedRootReader(args.readStoppedWslRootsFor)
  const providerRootOverrides = args.providerRootOverrides ?? resolveEnvironmentSkillProviderRoots()
  const taskFolderRepoPaths = args.cwd ? await readTaskFolderMemberRepoPaths(args.cwd) : []
  // CLAUDE_CONFIG_DIR may relocate Claude's plugin metadata into a WSL distro.
  const claudeConfigDir = resolveClaudeConfigDir(homeDir, providerRootOverrides.claude)
  const stoppedMetadata = await stoppedPluginMetadataDirs(
    includePlugins ? [pluginCwd, claudeConfigDir] : [],
    mayReadStopped
  )
  // Filter before the WSL gate: a home-only scan must not ask wsl.exe about repo roots it drops.
  const candidateRoots = [
    ...buildSkillDiscoverySources({
      ...args,
      homeDir,
      providerRootOverrides,
      taskFolderRepoPaths
    }),
    ...(includePlugins
      ? await waitForPromiseWithSignal(
          discoverPluginSkillSources({
            homeDir,
            claudeConfigDir: stoppedMetadata.has(claudeConfigDir) ? null : claudeConfigDir,
            ...(pluginCwd && !stoppedMetadata.has(pluginCwd) ? { cwd: pluginCwd } : {}),
            signal: args.signal
          }),
          args.signal
        )
      : [])
  ].filter((root) => rootMayContainSourceKind(root, args.sourceKinds))
  // Host-only root sets never await the WSL gate.
  const { readable, unavailable } =
    gateStopped && candidateRoots.some((root) => wslDistroForPath(root.path))
      ? await splitStoppedWslDistroRoots(candidateRoots, mayReadStopped)
      : { readable: candidateRoots, unavailable: [] }
  // Resolve only roots that may be touched, so a relocated home in a stopped distro stays down.
  const roots = await waitForPromiseWithSignal(resolveRelocatedHomes(readable), args.signal)
  args.signal?.throwIfAborted()
  const summaryReads: SkillSummaryReads = new Map()
  const scans = await waitForPromiseWithSignal(
    Promise.all(roots.map((root) => scanRootShared(root, refresh, summaryReads))),
    args.signal
  )
  const sources: SkillDiscoverySource[] = [
    ...roots.map((root, index): SkillDiscoverySource => ({
      ...root,
      providers: [...root.providers],
      exists: scans[index].value.exists,
      skippedReason: scans[index].value.unavailable
        ? 'unavailable'
        : scans[index].value.exists
          ? undefined
          : 'missing'
    })),
    ...(!args.sourceKinds?.length || args.sourceKinds.includes('repo')
      ? buildRemoteRepoSkillSources(args.repos ?? [])
      : []),
    ...[...unavailable, ...[...stoppedMetadata].map(stoppedPluginRoot)]
      .filter((root) => rootMayContainSourceKind(root, args.sourceKinds))
      .map(unavailableSkillSource)
  ]
  const normalizedNames = args.names
    ?.flatMap((name) => bundledSkillNames(name.trim().toLowerCase()))
    .filter(Boolean)
  const expectedNames = normalizedNames?.length ? new Set(normalizedNames) : undefined
  const seen = new Map<string, DiscoveredSkill>()
  const syncedFolders = new Map<string, ClaudeSyncedSkillFolder>()
  for (const { value } of scans) {
    for (const skill of value.skills) {
      if (args.sourceKinds?.length && !args.sourceKinds.includes(skill.sourceKind)) {
        continue
      }
      if (
        expectedNames &&
        !expectedNames.has(skill.name.trim().toLowerCase()) &&
        !expectedNames.has(basename(skill.directoryPath).trim().toLowerCase())
      ) {
        continue
      }
      mergeScannedSkill(seen, syncedFolders, skill)
    }
  }
  const copyKeyByPath = await waitForPromiseWithSignal(
    identicalSyncedFolderKeys(syncedFolders),
    args.signal
  )
  const skills = sortDiscoveredSkills(
    (
      await withoutBundledSkillCompatibilityCopies(mergeClaudeSyncedCopies(seen, copyKeyByPath))
    ).map(({ skillFolders, ...skill }) => ({
      ...skill,
      ...skillFoldersCopy(skill, skillFolders),
      name: requestedBundledSkillName(skill.name, args.names)
    }))
  )
  // Log filesystem work only, using hashed root ids rather than private labels/paths.
  const walked = roots.filter((_, index) => !scans[index].cached).map((root) => root.id)
  if (walked.length > 0) {
    // Present-root count distinguishes large root sets from large trees; cap ids as repo count grows.
    const present = sources.filter((source) => source.exists).length
    console.info(
      `[skills] scan roots=${roots.length} present=${present} walked=${walked.length} skills=${skills.length} ms=${Date.now() - startedAt} ids=${walked.slice(0, MAX_LOGGED_ROOT_IDS).join(',')}`
    )
  }
  return {
    skills,
    sources: sortSkillDiscoverySources(sources),
    scannedAt: Date.now()
  }
}
