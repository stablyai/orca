import * as path from 'node:path'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { InFlightPromiseDedupe } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { readStampWithinDeadline, type StampProbes } from './deadline-bounded-stamp'
import {
  canProveUnchangedByStamp,
  readHostFilesStamp,
  type WorktreeDiffStamp
} from './worktree-diff-stamp'
import {
  buildStampedGitConfig,
  configFileKey,
  dedupeConfigFiles,
  isWithinDirectory,
  parseStampedGitConfigList,
  resolveConfigLocations,
  waitBounded,
  type ConfigLocations,
  type StampedGitConfigKey
} from './stamped-git-config-parser'
import {
  readGitConfigEnvironment,
  type GitConfigEnvironment
} from './stamped-git-config-environment'

import {
  canReadForEnvironment,
  canRequestConfigScope,
  readConfigList,
  runsGitInWsl
} from './stamped-git-config-command'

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
const SHARED_REPO_READ_WAIT_MS = 2_000
const cachedConfigs = new BoundedMap<string, CachedConfig>({ maxEntries: 4096 })
const cachedRepoConfigs = new BoundedMap<string, SharedRepoConfig>({ maxEntries: 1024 })
const discoveredSystemConfigFiles = new BoundedMap<string, BoundedMap<string, string>>({
  maxEntries: 16
})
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

/** Read config once and reuse it while every stamped input is unchanged, so polls spawn nothing; null when unstampable. */
export async function readStampedGitConfig(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<StampedGitConfig | null> {
  const environment = readGitConfigEnvironment(worktreePath, process.env, process.platform)
  if (!environment || runsGitInWsl(worktreePath, options)) {
    return null
  }
  const key = JSON.stringify([environment.key, worktreePath])
  const cached = cachedConfigs.get(key)
  if (cached?.stamp && performance.now() - cached.atMs < STAMPED_GIT_CONFIG_MAX_AGE_MS) {
    const stamp = await readConfigFilesStamp(worktreePath, cached.config.files)
    if (!stamp) {
      return null
    }
    if (stamp.value === cached.stamp.value) {
      return canReadForEnvironment(worktreePath, options, environment) ? cached.config : null
    }
  }
  // Shared by concurrent pollers, so one caller's abort must not cancel the others' read.
  const { signal: _signal, ...sharedOptions } = options
  const config = await configReads.run(key, () =>
    readConfig(worktreePath, sharedOptions, environment, key, cached)
  )
  return config && canReadForEnvironment(worktreePath, options, environment) ? config : null
}

async function tryReuseSharedRepoConfig(
  worktreePath: string,
  key: string,
  locations: ConfigLocations,
  environment: GitConfigEnvironment,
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
  const config = buildStampedGitConfig(shared.values, files, locations, environment)
  cachedConfigs.set(key, {
    config,
    stamp: canProveUnchangedByStamp(fullStamp) ? fullStamp : null,
    atMs: shared.atMs
  })
  return config
}

async function readConfig(
  worktreePath: string,
  options: GitRuntimeOptions,
  environment: GitConfigEnvironment,
  key: string,
  cached: CachedConfig | undefined
): Promise<StampedGitConfig | null> {
  const locations = await resolveConfigLocations(worktreePath, options)
  if (!locations) {
    return null
  }
  const worktreeConfigPath = path.join(locations.gitDir, 'config.worktree')
  const allowRepoSharing = environment.allowRepoSharing && canRequestConfigScope(environment)
  const repoKey = JSON.stringify([environment.key, configFileKey(locations.commonDir)])
  if (allowRepoSharing) {
    // Only await reuse when a shared entry exists so cold-start callers register sharedRepoReads without yielding.
    if (cachedRepoConfigs.has(repoKey)) {
      const reused = await tryReuseSharedRepoConfig(
        worktreePath,
        key,
        locations,
        environment,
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
          key,
          locations,
          environment,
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
    environment,
    key,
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
  environment: GitConfigEnvironment,
  key: string,
  cached: CachedConfig | undefined,
  locations: ConfigLocations,
  repoKey: string,
  worktreeConfigPath: string,
  allowRepoSharing: boolean
): Promise<StampedGitConfig | null> {
  // Build candidates synchronously at read time so system configs discovered during prior awaits are always stamped.
  const candidates = [
    path.join(locations.commonDir, 'config'),
    worktreeConfigPath,
    ...environment.globalFiles,
    ...environment.systemFiles
  ]
  const discoveredFiles = canRequestConfigScope(environment)
    ? (discoveredSystemConfigFiles.get(environment.key)?.values() ?? [])
    : []
  // Stamp before reading, including inputs the last read named, so an edit during the read invalidates.
  const stampedFiles = dedupeConfigFiles([
    ...candidates,
    ...discoveredFiles,
    ...(cached?.config.files ?? [])
  ])
  const worktreeConfigKey = configFileKey(worktreeConfigPath)
  const sharedStampedFiles = stampedFiles.filter(
    (file) => configFileKey(file) !== worktreeConfigKey
  )
  const [stampBefore, worktreeConfigStamp, sharedStampBefore] = await Promise.all([
    readConfigFilesStamp(worktreePath, stampedFiles),
    allowRepoSharing
      ? readConfigFilesStamp(worktreePath, [worktreeConfigPath])
      : Promise.resolve(null),
    allowRepoSharing
      ? readConfigFilesStamp(locations.commonDir, sharedStampedFiles)
      : Promise.resolve(null)
  ])
  if (!stampBefore) {
    return null
  }
  const list = await readConfigList(worktreePath, options, environment)
  if (!list || !canReadForEnvironment(worktreePath, options, environment)) {
    return null
  }
  const parsed = parseStampedGitConfigList(list.stdout, locations, list.scoped, environment.home)
  if (!parsed) {
    return null
  }
  const { values, inputFiles, systemFiles, hasNonFileOrigin } = parsed
  // A conditional system include can contribute unrelated descendants with the same scope.
  if (
    environment.discoverSystemFiles &&
    !parsed.hasSystemConditionalInclude &&
    systemFiles.size > 0
  ) {
    const discovered =
      discoveredSystemConfigFiles.get(environment.key) ??
      new BoundedMap<string, string>({ maxEntries: 16 })
    for (const [originKey, originFile] of systemFiles) {
      discovered.set(originKey, originFile)
    }
    discoveredSystemConfigFiles.set(environment.key, discovered)
  }
  const files = dedupeConfigFiles([...(list.scoped ? stampedFiles : candidates), ...inputFiles])
  const config = buildStampedGitConfig(values, files, locations, environment)
  // Inputs first named by this read were not stamped before it; keep them so the next read can cache.
  const provable =
    !hasNonFileOrigin &&
    files.length === stampedFiles.length &&
    (list.scoped || files.every((file, index) => file === stampedFiles[index])) &&
    canProveUnchangedByStamp(stampBefore)
  const atMs = performance.now()
  cachedConfigs.set(key, {
    config,
    stamp: provable ? stampBefore : null,
    atMs
  })
  const worktreeConfigMissing =
    worktreeConfigStamp !== null &&
    worktreeConfigStamp.newestTimestampMs === Number.NEGATIVE_INFINITY
  const hasWorktreeScopedInput =
    parsed.hasWorktreeOrigin ||
    (configFileKey(locations.gitDir) !== configFileKey(locations.commonDir) &&
      inputFiles.some((file) => isWithinDirectory(file, locations.gitDir)))
  if (
    allowRepoSharing &&
    list.scoped &&
    provable &&
    worktreeConfigMissing &&
    !parsed.hasConditionalInclude &&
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
