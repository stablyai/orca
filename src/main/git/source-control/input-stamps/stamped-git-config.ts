import { access } from 'node:fs/promises'
import * as path from 'node:path'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { InFlightPromiseDedupe } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { readStampWithinDeadline, type StampProbes } from './deadline-bounded-stamp'
import { resolveGitCommonDir, resolveGitDir } from '../resolve-git-dir'
import {
  canProveUnchangedByStamp,
  readHostFilesStamp,
  type WorktreeDiffStamp
} from './worktree-diff-stamp'
import {
  buildStampedGitConfig,
  gitHomeDirectories,
  isWithinDirectory,
  parseStampedGitConfigList,
  repoConfigCacheKey,
  type ConfigLocations,
  type StampedGitConfigKey
} from './stamped-git-config-parser'

export type { StampedGitConfigKey }

/** Effective Git config of a worktree whose config inputs the host can stamp. */
export type StampedGitConfig = {
  /** Retained canonical keys; the last value wins, as in Git. A bare key reads as `true`. */
  values: ReadonlyMap<StampedGitConfigKey, string>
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
  sharedFiles: readonly string[]
  stamp: WorktreeDiffStamp
  atMs: number
}

// System config created after a read has no known path to stamp; bound how long that can go unseen.
const STAMPED_GIT_CONFIG_MAX_AGE_MS = 5 * 60_000
const cachedConfigs = new BoundedMap<string, CachedConfig>({ maxEntries: 256 })
const cachedRepoConfigs = new BoundedMap<string, SharedRepoConfig>({ maxEntries: 128 })
const discoveredSystemConfigFiles = new BoundedMap<string, true>({ maxEntries: 16 })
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
  return Boolean(options.wslDistro || wslDistroForCommand(worktreePath))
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
  const files = [...shared.sharedFiles, worktreeConfigPath]
  const config = buildStampedGitConfig(shared.values, files, locations)
  const fullStamp = await readConfigFilesStamp(worktreePath, files)
  cachedConfigs.set(worktreePath, {
    config,
    stamp: fullStamp && canProveUnchangedByStamp(fullStamp) ? fullStamp : null,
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
  const repoKey = repoConfigCacheKey(locations.commonDir)
  const reused = await tryReuseSharedRepoConfig(
    worktreePath,
    locations,
    repoKey,
    worktreeConfigPath
  )
  if (reused) {
    return reused
  }
  const inFlightRepoRead = sharedRepoReads.get(repoKey)
  if (inFlightRepoRead) {
    await inFlightRepoRead.catch(() => undefined)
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
  const readPromise = readUncachedConfig(
    worktreePath,
    options,
    cached,
    locations,
    repoKey,
    worktreeConfigPath
  )
  if (!sharedRepoReads.has(repoKey)) {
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
  worktreeConfigPath: string
): Promise<StampedGitConfig | null> {
  // Stamp before reading, including inputs the last read named, so an edit during the read invalidates.
  const stampedFiles = [...new Set([...locations.candidates, ...(cached?.config.files ?? [])])]
  const sharedStampedFiles = stampedFiles.filter((file) => file !== worktreeConfigPath)
  const [stampBefore, worktreeConfigStamp, sharedStampBefore] = await Promise.all([
    readConfigFilesStamp(worktreePath, stampedFiles),
    readConfigFilesStamp(worktreePath, [worktreeConfigPath]),
    readConfigFilesStamp(locations.commonDir, sharedStampedFiles)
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
    inputFiles,
    originFiles,
    includeTargets,
    hasConditionalInclude,
    hasNonFileOrigin
  } = parseStampedGitConfigList(stdout, locations)
  if (!process.env.GIT_CONFIG_NOSYSTEM && !process.env.GIT_CONFIG_SYSTEM) {
    const candidateSet = new Set(locations.candidates)
    for (const originFile of originFiles) {
      if (
        !candidateSet.has(originFile) &&
        !includeTargets.has(originFile) &&
        !isWithinDirectory(originFile, locations.commonDir) &&
        !isWithinDirectory(originFile, locations.gitDir)
      ) {
        discoveredSystemConfigFiles.set(originFile, true)
      }
    }
  }
  const files = [...new Set([...stampedFiles, ...inputFiles])]
  const config = buildStampedGitConfig(values, files, locations)
  // Inputs first named by this read were not stamped before it; keep them so the next read can cache.
  const provable =
    stampBefore !== null &&
    files.length === stampedFiles.length &&
    canProveUnchangedByStamp(stampBefore)
  const atMs = performance.now()
  cachedConfigs.set(worktreePath, {
    config,
    stamp: provable ? stampBefore : null,
    atMs
  })
  const worktreeConfigMissing =
    worktreeConfigStamp !== null &&
    worktreeConfigStamp.newestTimestampMs === Number.NEGATIVE_INFINITY
  const hasWorktreeScopedInput =
    locations.gitDir !== locations.commonDir &&
    inputFiles.some((file) => isWithinDirectory(file, locations.gitDir))
  if (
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
      sharedFiles: sharedStampedFiles,
      stamp: sharedStampBefore,
      atMs
    })
  }
  return config
}

async function resolveConfigLocations(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<ConfigLocations | null> {
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options)
  if (!hostWorktreePath) {
    return null
  }
  const gitDir = await resolveGitDir(hostWorktreePath, options)
  // A folder inside a repository has no gitdir of its own, so its repo config path is unknown.
  let commonDir: string
  try {
    await access(gitDir)
    commonDir = await resolveGitCommonDir(gitDir)
  } catch {
    return null
  }
  const { home, xdgConfigHome } = gitHomeDirectories()
  const systemCandidates = process.env.GIT_CONFIG_NOSYSTEM
    ? []
    : process.env.GIT_CONFIG_SYSTEM
      ? [process.env.GIT_CONFIG_SYSTEM]
      : [...discoveredSystemConfigFiles.keys()]
  const candidates = [
    path.join(commonDir, 'config'),
    path.join(gitDir, 'config.worktree'),
    ...(process.env.GIT_CONFIG_GLOBAL
      ? [process.env.GIT_CONFIG_GLOBAL]
      : [path.join(home, '.gitconfig'), path.join(xdgConfigHome, 'git', 'config')]),
    ...systemCandidates
  ]
  return { hostWorktreePath, gitDir, commonDir, candidates }
}
