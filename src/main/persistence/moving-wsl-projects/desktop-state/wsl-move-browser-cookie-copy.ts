/**
 * The `browser-cookies` rewrite store (owner decision 3): a committed WSL move copies the
 * desktop's in-app browser cookies once into the WSL host's route partition, or records why the
 * host starts on a fresh partition instead. Browser profiles are global, not per project, so each
 * profile's whole jar is copied, once per host partition, by the first move into that host.
 */
import { readSavedRuntimeEnvironmentIds } from '../../../ipc/runtime-environments/catalog/runtime-environment-saved-ids'
import type { CookieCopyGenerations } from '../../../browser/cookies/browser-cookie-copy-owner'
import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  emptyWslMoveBrowserCookieCopyCounts,
  WSL_MOVE_BROWSER_COOKIE_COPY_MAX_PROFILES,
  type WslMoveBrowserCookieCopy,
  type WslMoveBrowserCookieCopyCounts,
  type WslMoveBrowserCookieFreshPartitionReason
} from '../../../../shared/wsl-move/wsl-move-browser-cookie-copy'
import type {
  WslHostBrowserRouteStorage,
  WslHostBrowserRouteStorageResult
} from '../../../browser/routing/local-host-partitions/wsl-host-browser-route-partition'
import { readCopyLedger, recordOutcome } from './wsl-move-browser-cookie-ledger'
export { skipPendingWslMoveBrowserCookieCopies } from './wsl-move-browser-cookie-ledger'
import type { WslMoveDesktopRewriteContext } from './wsl-move-desktop-rewrite-stores'

export type WslMoveBrowserCookieCopyDependencies = {
  userDataPath: string
  /**
   * False until a partition may be opened (after the pending cookie import replay) and an app
   * window exists, so destroying the copy's hidden windows never closes the last one.
   */
  sessionsReady: () => boolean
  orcaProfileId: () => string | null
  listEnvironments: () =>
    | readonly KnownRuntimeEnvironment[]
    | Promise<readonly KnownRuntimeEnvironment[]>
  listBrowserProfiles: () => readonly { id: string; partition: string }[]
  resolveHostStorage: (
    orcaProfileId: string,
    environment: KnownRuntimeEnvironment
  ) => WslHostBrowserRouteStorageResult
  reserveHostPartitions: (
    storage: WslHostBrowserRouteStorage,
    profileIds: readonly string[],
    eligible: (id: string, partition: string) => boolean
  ) => {
    partitions: string[]
    release: () => void
  }
  captureHostEpoch: (environmentId: string) => () => boolean
  readProfileEpoch: (environmentId: string, profileId: string) => number
  snapshotPartitionGenerations: () => (partition: string) => number
  wasPartitionCleared: (partition: string, generation: number) => boolean
  copyCookies: (
    sourcePartition: string,
    destinationPartition: string,
    isRouteCurrent: () => boolean,
    generations: CookieCopyGenerations,
    excludeGoogle: boolean
  ) => Promise<WslMoveBrowserCookieCopyCounts>
  flushCookies: (partition: string) => Promise<void>
}

export type WslMoveBrowserCookieCopyPreview =
  | { kind: 'copy' }
  | { kind: 'fresh-partition'; reason: WslMoveBrowserCookieFreshPartitionReason }

/** What a move into `environment` would do with the logins; the move preview shows the reason. */
export function previewWslMoveBrowserCookieCopy(
  dependencies: Pick<WslMoveBrowserCookieCopyDependencies, 'resolveHostStorage'>,
  orcaProfileId: string,
  environment: KnownRuntimeEnvironment | undefined
): WslMoveBrowserCookieCopyPreview {
  if (!environment) {
    return { kind: 'fresh-partition', reason: 'destination-environment-missing' }
  }
  const storage = dependencies.resolveHostStorage(orcaProfileId, environment)
  return storage.kind === 'stable'
    ? { kind: 'copy' }
    : { kind: 'fresh-partition', reason: storage.reason }
}

/**
 * Before a move commits (R44): a WSL host without its deployment link has no stable partition, so
 * the live connection is re-saved once to restore the link. If logins still cannot carry, the
 * preview says so; the move is never blocked for it.
 */
export async function ensureWslMoveDestinationBrowserLogins(dependencies: {
  resolveEnvironment: () => KnownRuntimeEnvironment | Promise<KnownRuntimeEnvironment>
  resaveConnection: () => void | Promise<void>
  orcaProfileId: () => string | null
  resolveHostStorage: WslMoveBrowserCookieCopyDependencies['resolveHostStorage']
}): Promise<{
  environment: KnownRuntimeEnvironment
  notCarried?: WslMoveBrowserCookieFreshPartitionReason
}> {
  let environment = await dependencies.resolveEnvironment()
  if (!environment.orcadDeployment) {
    await dependencies.resaveConnection()
    environment = await dependencies.resolveEnvironment()
  }
  const orcaProfileId = dependencies.orcaProfileId()
  if (!orcaProfileId) {
    return { environment }
  }
  const preview = previewWslMoveBrowserCookieCopy(dependencies, orcaProfileId, environment)
  return preview.kind === 'copy' ? { environment } : { environment, notCarried: preview.reason }
}

/**
 * The store's `run`. Idempotent: a crash after the copy but before the ledger entry re-runs it,
 * and the merge then finds every cookie already present. The source partition is only read.
 * The reservation spans binding, copying and flushing, including a late run after a store timeout.
 */
export async function runWslMoveBrowserCookieCopy(
  dependencies: WslMoveBrowserCookieCopyDependencies,
  context: Pick<WslMoveDesktopRewriteContext, 'cutover'>
): Promise<void> {
  if (!dependencies.sessionsReady()) {
    // No ledger entry: the pass after the first window shows retries it.
    throw new Error('wsl_move_browser_sessions_not_ready')
  }
  const orcaProfileId = dependencies.orcaProfileId()
  if (!orcaProfileId) {
    throw new Error('wsl_move_browser_sessions_not_ready')
  }
  const { cutover } = context
  // Destination partition names are only known after the asynchronous environment lookup.
  const generationAtStart = dependencies.snapshotPartitionGenerations()
  const isHostCurrent = dependencies.captureHostEpoch(cutover.destinationEnvironmentId)
  const environment = (await dependencies.listEnvironments()).find(
    (entry) => entry.id === cutover.destinationEnvironmentId
  )
  if (!environment) {
    const savedIds = await readSavedRuntimeEnvironmentIds(dependencies.userDataPath)
    if (!savedIds || savedIds.has(cutover.destinationEnvironmentId) || !isHostCurrent()) {
      throw new Error('wsl_move_browser_destination_unavailable')
    }
    recordOutcome(dependencies.userDataPath, cutover.migrationId, {
      outcome: 'fresh-partition',
      reason: 'destination-environment-missing'
    })
    return
  }
  if (!isHostCurrent()) {
    throw new Error('browser_partition_cookie_copy_canceled')
  }
  const storage = dependencies.resolveHostStorage(orcaProfileId, environment)
  if (storage.kind !== 'stable') {
    recordOutcome(dependencies.userDataPath, cutover.migrationId, {
      outcome: 'fresh-partition',
      reason: storage.reason
    })
    return
  }
  const profiles = dependencies.listBrowserProfiles()
  const { alreadyCopied, skippedProfileIds, googleExcludedProfileIds } = readCopyLedger(
    dependencies.userDataPath,
    cutover
  )
  const sources = new Map(profiles.map(({ id, partition }) => [id, partition]))
  const readProfileEpoch = (id: string) =>
    dependencies.readProfileEpoch(cutover.destinationEnvironmentId, id)
  const clearedSinceStart = (partition: string) =>
    dependencies.wasPartitionCleared(partition, generationAtStart(partition))
  const clearedProfile = (id: string, destination: string) =>
    readProfileEpoch(id) !== 0 ||
    clearedSinceStart(sources.get(id)!) ||
    clearedSinceStart(destination)
  let batch: ReturnType<WslMoveBrowserCookieCopyDependencies['reserveHostPartitions']>
  try {
    batch = dependencies.reserveHostPartitions(
      storage.storage,
      profiles.map((profile) => profile.id),
      (id, partition) =>
        !skippedProfileIds.has(id) &&
        !alreadyCopied.has(partition) &&
        !clearedProfile(id, partition)
    )
  } catch (error) {
    if (
      !(error instanceof Error) ||
      (error.message !== 'browser_route_partition_binding_conflict' &&
        error.message !== 'browser_route_partition_binding_capacity')
    ) {
      throw error
    }
    recordOutcome(dependencies.userDataPath, cutover.migrationId, {
      outcome: 'fresh-partition',
      reason:
        error.message === 'browser_route_partition_binding_capacity'
          ? 'destination-partition-capacity'
          : 'destination-partition-conflict'
    })
    return
  }
  try {
    const copies = profiles.map((profile, index) => {
      const destinationPartition = batch.partitions[index]
      return {
        profile,
        destinationPartition,
        generations: {
          source: generationAtStart(profile.partition),
          destination: generationAtStart(destinationPartition)
        }
      }
    })
    const written: string[] = []
    const results: Extract<WslMoveBrowserCookieCopy, { outcome: 'copied' }>['profiles'] = []
    try {
      for (const copy of copies) {
        const { profile, destinationPartition, generations } = copy
        const cleared = clearedProfile(profile.id, destinationPartition)
        const copiedBefore = alreadyCopied.has(destinationPartition)
        let counts: WslMoveBrowserCookieCopyCounts
        if (copiedBefore || skippedProfileIds.has(profile.id) || cleared) {
          skippedProfileIds.add(profile.id)
          counts = emptyWslMoveBrowserCookieCopyCounts()
        } else {
          counts = await dependencies.copyCookies(
            profile.partition,
            destinationPartition,
            () => isHostCurrent() && readProfileEpoch(profile.id) === 0,
            generations,
            googleExcludedProfileIds.has(profile.id)
          )
          written.push(destinationPartition)
        }
        results.push({
          browserProfileId: profile.id,
          destinationPartition,
          alreadyCopied: copiedBefore,
          counts
        })
      }
      const flushes = await Promise.allSettled(
        written.map(async (partition) => dependencies.flushCookies(partition))
      )
      const failed = flushes.find((result) => result.status === 'rejected')
      if (failed) {
        throw failed.reason
      }
      if (!isHostCurrent()) {
        throw new Error('browser_partition_cookie_copy_canceled')
      }
    } finally {
      // A retry takes a fresh snapshot, so journal clears even if a copy threw or another jar was busy.
      for (const copy of copies) {
        if (clearedProfile(copy.profile.id, copy.destinationPartition)) {
          skippedProfileIds.add(copy.profile.id)
        }
      }
      if (results.length === copies.length || skippedProfileIds.size > 0) {
        recordOutcome(dependencies.userDataPath, cutover.migrationId, {
          outcome: 'copied',
          ...(skippedProfileIds.size > 0 ? { skippedProfileIds: [...skippedProfileIds] } : {}),
          settledPartitions: results.map((result) => result.destinationPartition),
          profiles: results.slice(0, WSL_MOVE_BROWSER_COOKIE_COPY_MAX_PROFILES)
        })
      }
    }
  } finally {
    batch.release()
  }
}
