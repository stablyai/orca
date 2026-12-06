import * as path from 'node:path'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { InFlightPromiseDedupe } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'
import { readStampWithinDeadline, type StampProbes } from './deadline-bounded-stamp'
import {
  canProveUnchangedByStamp,
  readHostFilesStamp,
  type WorktreeDiffStamp
} from './worktree-diff-stamp'
import {
  buildConfigCandidates,
  buildStampedGitConfig,
  configFileKey,
  dedupeConfigFiles,
  hasRelativeConfigEnvOverride,
  isWithinDirectory,
  parseStampedGitConfigList,
  repoConfigCacheKey,
  resolveConfigLocations,
  waitBounded,
  type ConfigLocations,
  type StampedGitConfigKey
} from './stamped-git-config-parser'

export type { StampedGitConfigKey }

/** Effective Git config of a worktree whose config inputs the host can stamp. */
export type StampedGitConfig = {
  /** Retained canonical keys; the last value wins, as in Git. A bare key reads as `true`. */
  values: ReadonlyMap<StampedGitConfigKey, string>
  /** Diff driver names that define a non-empty `diff.<driver>.textconv` command. */
  diffTextconvDrivers: ReadonlySet<string>
  /** Host paths of every config input: files Git read, include targets, and standard files it could create. */
  files: readonly string[]
  /** info/attributes and the global attributes file, which shape diffs without being config. */
  attributeFiles: readonly string[]
}

type CachedConfig = {
  config: StampedGitConfig
  /** Null when the read could not prove its files unchanged; the entry then only seeds the next stamp. */
  stamp: WorktreeDiffStamp | null
  atMs: number
}

type SharedRepoConfig = {
  values: ReadonlyMap<StampedGitConfigKey, string>
  diffTextconvDrivers: ReadonlySet<string>
  sharedFiles: readonly string[]
  stamp: WorktreeDiffStamp
  atMs: number
}

// System config created after a read has no known path to stamp; bound how long that can go unseen.
const STAMPED_GIT_CONFIG_MAX_AGE_MS = 5 * 60_000
const SHARED_REPO_READ_WAIT_MS = 2_000
const cachedConfigs = new BoundedMap<string, CachedConfig>({ maxEntries: 4096 })
const cachedRepoConfigs = new BoundedMap<string, SharedRepoConfig>({ maxEntries: 1024 })
const discoveredSystemConfigFiles = new BoundedMap<string, string>({ maxEntries: 16 })

/** System config origins discovered by prior `git config --list --show-origin` reads. */
export function getDiscoveredSystemConfigFiles(): string[] {
  return Array.from(discoveredSystemConfigFiles.values())
}
const configReads = new InFlightPromiseDedupe<StampedGitConfig | null>()
const sharedRepoReads = new Map<string, Promise<unknown>>()
const configStampProbes: StampProbes = new Map()

function readConfigFilesStamp(
  scopeKey: string,
  files: readonly string[]
): Promise<WorktreeDiffStamp | null> {
  return readStampWithinDeadline(configStampProbes, JSON.stringify([scopeKey, files]), () =>
    readHostFilesStamp(files)
  )
}

/** True where Node cannot stamp what Git reads: WSL Git uses the distro's files, not the host's. */
function runsGitInWsl(worktreePath: string, options: GitRuntimeOptions): boolean {
  const routed = routeLocalGitOptions({
    cwd: worktreePath,
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {})
  })
  return Boolean(routed.wslDistro || wslDistroForCommand(worktreePath))
}

/** Read config once and reuse it while every stamped input is unchanged, so polls spawn nothing; null when unstampable. */
export async function readStampedGitConfig(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<StampedGitConfig | null> {
  if (runsGitInWsl(worktreePath, options)) {
    return null
  }
  const key = worktreePath
  const cached = cachedConfigs.get(key)
  if (cached?.stamp && performance.now() - cached.atMs < STAMPED_GIT_CONFIG_MAX_AGE_MS) {
    const stamp = await readConfigFilesStamp(key, cached.config.files)
    if (!stamp) {
      return null
    }
    if (stamp.value === cached.stamp.value) {
      return cached.config
    }
  }
  // Shared by concurrent pollers, so one caller's abort must not cancel the others' read.
  const { signal: _signal, ...sharedOptions } = options
  return configReads.run(key, () => readConfig(worktreePath, sharedOptions, cached))
}

async function tryReuseSharedRepoConfig(
  worktreePath: string,
  locations: ConfigLocations,
  repoKey: string,
  worktreeConfigPath: string
): Promise<StampedGitConfig | null> {
  const shared = cachedRepoConfigs.get(repoKey)
  if (!shared || performance.now() - shared.atMs >= STAMPED_GIT_CONFIG_MAX_AGE_MS) {
    return null
  }
  const files = dedupeConfigFiles([...shared.sharedFiles, worktreeConfigPath])
  // Capture fullStamp before revalidating sharedStamp so a deletion during reuse cannot pin stale values.
  const fullStamp = await readConfigFilesStamp(worktreePath, files)
  if (!fullStamp) {
    return null
  }
  const [worktreeConfigStamp, sharedStamp] = await Promise.all([
    readConfigFilesStamp(worktreePath, [worktreeConfigPath]),
    readConfigFilesStamp(locations.commonDir, shared.sharedFiles)
  ])
  if (
    !worktreeConfigStamp ||
    worktreeConfigStamp.newestTimestampMs !== Number.NEGATIVE_INFINITY ||
    !sharedStamp ||
    sharedStamp.value !== shared.stamp.value
  ) {
    return null
  }
  const config = buildStampedGitConfig(shared.values, shared.diffTextconvDrivers, files, locations)
  cachedConfigs.set(worktreePath, {
    config,
    stamp: canProveUnchangedByStamp(fullStamp) ? fullStamp : null,
    atMs: shared.atMs
  })
  return config
}

async function readConfig(
  worktreePath: string,
  options: GitRuntimeOptions,
  cached: CachedConfig | undefined
): Promise<StampedGitConfig | null> {
  const locations = await resolveConfigLocations(worktreePath, options)
  if (!locations) {
    return null
  }
  const worktreeConfigPath = path.join(locations.gitDir, 'config.worktree')
  const allowRepoSharing = !hasRelativeConfigEnvOverride()
  const repoKey = repoConfigCacheKey(locations.commonDir)
  if (allowRepoSharing) {
    // Only await reuse when a shared entry exists so cold-start callers register sharedRepoReads without yielding.
    if (cachedRepoConfigs.has(repoKey)) {
      const reused = await tryReuseSharedRepoConfig(
        worktreePath,
        locations,
        repoKey,
        worktreeConfigPath
      )
      if (reused) {
        return reused
      }
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const inFlightRepoRead = sharedRepoReads.get(repoKey)
      if (!inFlightRepoRead) {
        break
      }
      await waitBounded(inFlightRepoRead, SHARED_REPO_READ_WAIT_MS)
      if (cachedRepoConfigs.has(repoKey)) {
        const reusedAfterInFlight = await tryReuseSharedRepoConfig(
          worktreePath,
          locations,
          repoKey,
          worktreeConfigPath
        )
        if (reusedAfterInFlight) {
          return reusedAfterInFlight
        }
      }
    }
  }
  const readPromise = readUncachedConfig(
    worktreePath,
    options,
    cached,
    locations,
    repoKey,
    worktreeConfigPath,
    allowRepoSharing
  )
  if (allowRepoSharing && !sharedRepoReads.has(repoKey)) {
    sharedRepoReads.set(repoKey, readPromise)
    void readPromise.finally(() => {
      if (sharedRepoReads.get(repoKey) === readPromise) {
        sharedRepoReads.delete(repoKey)
      }
    })
  }
  return readPromise
}

async function readUncachedConfig(
  worktreePath: string,
  options: GitRuntimeOptions,
  cached: CachedConfig | undefined,
  locations: ConfigLocations,
  repoKey: string,
  worktreeConfigPath: string,
  allowRepoSharing: boolean
): Promise<StampedGitConfig | null> {
  // Build candidates synchronously at read time so system configs discovered during prior awaits are always stamped.
  const candidates = buildConfigCandidates(
    locations.hostWorktreePath,
    locations.gitDir,
    locations.commonDir,
    discoveredSystemConfigFiles.values()
  )
  // Stamp before reading, including inputs the last read named, so an edit during the read invalidates.
  const stampedFiles = dedupeConfigFiles([...candidates, ...(cached?.config.files ?? [])])
  const worktreeConfigKey = configFileKey(worktreeConfigPath)
  const sharedStampedFiles = stampedFiles.filter(
    (file) => configFileKey(file) !== worktreeConfigKey
  )
  const [stampBefore, worktreeConfigStamp, sharedStampBefore] = await Promise.all([
    readConfigFilesStamp(worktreePath, stampedFiles),
    readConfigFilesStamp(worktreePath, [worktreeConfigPath]),
    allowRepoSharing
      ? readConfigFilesStamp(locations.commonDir, sharedStampedFiles)
      : Promise.resolve(null)
  ])
  if (!stampBefore) {
    return null
  }
  let stdout: string
  try {
    stdout = (
      await gitExecFileAsync(
        ['config', '--list', '--show-origin', '-z'],
        gitReadOptionsForWorktree(worktreePath, options)
      )
    ).stdout
  } catch {
    return null
  }
  const {
    values,
    diffTextconvDrivers,
    inputFiles,
    originFiles,
    conditionalIncludeTargets,
    hasConditionalInclude,
    hasNonFileOrigin
  } = parseStampedGitConfigList(stdout, locations)
  if (!process.env.GIT_CONFIG_NOSYSTEM && !process.env.GIT_CONFIG_SYSTEM) {
    const candidateKeys = new Set(candidates.map(configFileKey))
    for (const originFile of originFiles) {
      const originKey = configFileKey(originFile)
      if (
        !candidateKeys.has(originKey) &&
        !conditionalIncludeTargets.has(originKey) &&
        !isWithinDirectory(originFile, locations.commonDir) &&
        !isWithinDirectory(originFile, locations.gitDir)
      ) {
        discoveredSystemConfigFiles.set(originKey, originFile)
      }
    }
  }
  const files = dedupeConfigFiles([...stampedFiles, ...inputFiles])
  const config = buildStampedGitConfig(values, diffTextconvDrivers, files, locations)
  // Inputs first named by this read were not stamped before it; keep them so the next read can cache.
  const provable = files.length === stampedFiles.length && canProveUnchangedByStamp(stampBefore)
  const atMs = performance.now()
  cachedConfigs.set(worktreePath, {
    config,
    stamp: provable ? stampBefore : null,
    atMs
  })
  const worktreeConfigMissing =
    worktreeConfigStamp !== null &&
    worktreeConfigStamp.newestTimestampMs === Number.NEGATIVE_INFINITY
  let hasWorktreeConfigOrigin = false
  for (const originFile of originFiles) {
    if (configFileKey(originFile) === worktreeConfigKey) {
      hasWorktreeConfigOrigin = true
      break
    }
  }
  const hasWorktreeScopedInput =
    hasWorktreeConfigOrigin ||
    (configFileKey(locations.gitDir) !== configFileKey(locations.commonDir) &&
      inputFiles.some((file) => isWithinDirectory(file, locations.gitDir)))
  if (
    allowRepoSharing &&
    provable &&
    worktreeConfigMissing &&
    !hasConditionalInclude &&
    !hasNonFileOrigin &&
    !hasWorktreeScopedInput &&
    sharedStampBefore !== null &&
    canProveUnchangedByStamp(sharedStampBefore)
  ) {
    cachedRepoConfigs.set(repoKey, {
      values,
      diffTextconvDrivers,
      sharedFiles: sharedStampedFiles,
      stamp: sharedStampBefore,
      atMs
    })
  }
  return config
}
