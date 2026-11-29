import type { MobileWebBundleManifestRead } from '../../transport/web-bundle/mobile-web-bundle-reply-schemas'
import type {
  MobileWebBundleFetchResult,
  MobileWebBundleReusableAssets
} from '../../transport/web-bundle/mobile-web-bundle-fetch'
import { joinUri } from './generation-cache-uri'
import { createGenerationHostOrder } from './generation-host-order'
import { createDeferredCommits, type UpdateClaim } from './generation-deferred-commits'
import {
  openActiveGeneration,
  resolveActiveGeneration,
  type ActiveRead,
  type ShellGenerationRead
} from './generation-active-read'
import { createGenerationCommit } from './generation-commit'
import { createOrphanStages } from './generation-orphan-stages'
import { sweepStagingRoots } from './generation-sweep'
import { adoptLegacyRoot } from './generation-legacy-root'
import { MANIFEST_FILE_NAME } from './generation-asset-path'
import { keepingAssets } from './generation-kept-assets'
import { reusableAssetsOf, reusableAssetsOfHosts } from './generation-reuse'
import { stagingAssetsOf } from './generation-staging-assets'
import type { GenerationFileSystem } from './generation-store-file-system'
import {
  GENERATIONS_DIRECTORY_NAME,
  listActivatedGenerationHosts
} from './generation-host-directories'
import { deriveHostCacheKey, isHostCacheKey } from './host-cache-key'
import type { MobileWebShellUpdateFailure } from '../update-recovery/mobile-web-shell-update-failure'
import {
  forgetHostUpdateFailuresIn,
  readUpdateFailureLog,
  recordUpdateFailureIn
} from './mobile-web-shell-update-failure-log'

const STAGING_DIRECTORY_NAME = 'tmp'

export const MAX_CACHED_HOSTS = 6

export type ActiveGeneration = {
  readonly buildId: string
  // The native view reads this tree; only the store may write it.
  readonly directory: string
  readonly manifest: MobileWebBundleManifestRead
}

export type StagedGeneration = {
  readonly hostKey: string
  readonly buildId: string
  readonly directory: string
  readonly manifest: MobileWebBundleManifestRead
}

export type { DeliveredCommitIncident, ShellGenerationRead } from './generation-active-read'

export type GenerationStore = {
  // Name the host, not its key: a waiting stage commits only for a caller that can be recorded against it.
  readActiveGeneration(hostId: string): Promise<ActiveGeneration | null>
  // The shell's read: the spare above never returns or consumes an incident.
  readShellGeneration(hostId: string): Promise<ShellGenerationRead>
  // The shell saw the incident to a definitive outcome.
  ackCommitIncident(hostKey: string, id: number): void
  // Name the build about to be fetched to reuse, and keep, its own assets from an earlier cut-off fetch.
  openReusableAssets(
    hostKey: string,
    fetching?: MobileWebBundleManifestRead
  ): Promise<MobileWebBundleReusableAssets>
  stageGeneration(
    hostKey: string,
    result: MobileWebBundleFetchResult,
    signal?: AbortSignal,
    reusable?: MobileWebBundleReusableAssets
  ): Promise<StagedGeneration>
  commitGeneration(staged: StagedGeneration): Promise<ActiveGeneration>
  // Commit later: the next readActiveGeneration for this host with no readers commits it, because commit deletes the old build.
  // Resolves once the stage waits, so a claim released after it sees the stage. `current` is read when
  // the queued step runs: an abandoned or already-deleted stage retires only itself and resolves false.
  deferCommit(staged: StagedGeneration, current?: () => boolean): Promise<boolean>
  // A mounted page reading this host's active build; release when it stops reading it.
  holdGeneration: ReturnType<typeof createDeferredCommits>['hold']
  // May this page fetch the build for a deferred commit, after any page already fetching it.
  claimUpdate(hostKey: string, buildId: string): Promise<UpdateClaim>
  abortStagedGeneration(staged: StagedGeneration): Promise<void>
  deleteHostCache(hostKey: string): Promise<void>
  // Best-effort Troubleshoot evidence; must never reject.
  recordUpdateFailure(failure: MobileWebShellUpdateFailure): Promise<void>
  // Oldest first; unreadable logs count as empty.
  readUpdateFailures(): Promise<readonly MobileWebShellUpdateFailure[]>
  // Key by host id so evidence outlives cached generations; never reject.
  forgetHostUpdateFailures(hostId: string): Promise<void>
}

export function createGenerationStore(options: {
  fileSystem: GenerationFileSystem
  // Runs before a host's built files are deleted, so nothing still reading them outlives them.
  beforeHostFilesDeleted?: (hostKey: string) => Promise<void>
  // An older root whose contents move here before any other work, so changing roots costs no download.
  legacyRootUri?: string
}): GenerationStore {
  const fs = options.fileSystem
  const hostOrder = createGenerationHostOrder(fs)
  // Accept only handles minted here; structural lookalikes must not authorize renaming or deleting caller-selected directories.
  const issuedHandles = new WeakSet<StagedGeneration>()
  const reuseSources = new WeakMap<
    MobileWebBundleReusableAssets,
    ReturnType<typeof reusableAssetsOf>
  >()

  const deferred = createDeferredCommits()
  // Only this store writes the tree, so a read answer stays true until it changes it.
  const activeMemo = new Map<string, ActiveGeneration>()
  const orphans = createOrphanStages(fs)
  let swept = false

  const hostRoot = (hostKey: string): string => joinUri(fs.rootUri, requireHostKey(hostKey))
  const generationsRoot = (hostKey: string): string =>
    joinUri(hostRoot(hostKey), GENERATIONS_DIRECTORY_NAME)
  const stagingRoot = (hostKey: string): string =>
    joinUri(hostRoot(hostKey), STAGING_DIRECTORY_NAME)

  async function dropHostTree(hostKey: string): Promise<void> {
    activeMemo.delete(hostKey)
    const waiting = deferred.drop(hostKey)
    try {
      await options.beforeHostFilesDeleted?.(hostKey)
      await fs.delete(hostRoot(hostKey))
    } catch (error) {
      // Custody outlives a failed delete: the waiting stage and whatever tmp still holds stay guarded.
      if (waiting !== null) {
        orphans.note(hostKey, waiting.directory)
      }
      orphans.noteUnknownRoot(hostKey, stagingRoot(hostKey))
      throw error
    }
    // Every stage under the host went with it.
    orphans.forget(hostKey)
  }

  async function enforceHostLimit(order: readonly string[]): Promise<void> {
    const hosts = await listActivatedGenerationHosts(fs)
    // Unlisted hosts sort first after index loss; keep the just-activated host last so it survives eviction.
    const evicted = new Set(
      [...hosts]
        .sort((left, right) => order.indexOf(left) - order.indexOf(right))
        .slice(0, Math.max(0, hosts.length - MAX_CACHED_HOSTS))
    )
    for (const host of evicted) {
      await dropHostTree(host)
    }
    await hostOrder.write(order.filter((key) => hosts.includes(key) && !evicted.has(key)))
  }

  const resolveActive = (hostKey: string, discardInvalid = true): Promise<ActiveRead> =>
    resolveActiveGeneration(
      fs,
      generationsRoot(hostKey),
      discardInvalid ? () => dropHostTree(hostKey) : null
    )

  async function readActive(
    hostKey: string,
    discardInvalid = true
  ): Promise<ActiveGeneration | null> {
    const read = await resolveActive(hostKey, discardInvalid)
    return read.kind === 'active' ? read.generation : null
  }

  async function stage(
    hostKey: string,
    result: MobileWebBundleFetchResult,
    signal?: AbortSignal,
    offered?: MobileWebBundleReusableAssets
  ): Promise<StagedGeneration> {
    if (signal?.aborted) {
      throw new Error('generation staging was aborted')
    }
    const manifest = result.manifest
    const directory = joinUri(stagingRoot(hostKey), manifest.buildId)
    const assets = stagingAssetsOf(directory, result)
    // Copy reused assets on the stage queue so sweeps and concurrent downloads cannot remove their source mid-copy.
    let reusable =
      result.reused.length > 0
        ? reuseSources.get(offered ?? (await openReusable(hostKey)))
        : reusableAssetsOf(fs, [])
    if (reusable === undefined) {
      throw new Error('generation store was handed reusable assets it did not issue')
    }
    if (result.reused.length > 0) {
      const current = await readActive(hostKey, false).catch(() => null)
      // A faster same-build download may already have retired the offer's source.
      if (current?.buildId === manifest.buildId) {
        reusable = reusableAssetsOf(fs, [current])
      }
    }
    // Discard prior residue; fresh writes over a partial tree would not form a verified generation.
    await fs.delete(directory)
    // A remembered orphan here is gone now; this directory becomes the new stage.
    orphans.forget(hostKey, directory)
    try {
      for (const { asset, uri, bytes } of assets) {
        await (bytes === null ? reusable.copyTo(asset, uri) : fs.writeBytes(uri, bytes))
      }
      // Write the manifest last so interrupted trees cannot appear activated.
      await fs.writeText(joinUri(directory, MANIFEST_FILE_NAME), JSON.stringify(manifest))
    } catch (error) {
      await fs.delete(directory).catch(() => undefined)
      throw error
    }
    const handle: StagedGeneration = { hostKey, buildId: manifest.buildId, directory, manifest }
    issuedHandles.add(handle)
    return handle
  }

  function requireIssuedHandle(staged: StagedGeneration): StagedGeneration {
    if (!issuedHandles.has(staged)) {
      throw new Error('generation store was handed a staged handle it did not issue')
    }
    return staged
  }

  const { commit, commitOrClean } = createGenerationCommit({
    fs,
    hostOrder,
    deferred,
    activeMemo,
    orphans,
    hostRoot,
    generationsRoot,
    requireIssuedHandle,
    beforeHostFilesDeleted: options.beforeHostFilesDeleted,
    enforceHostLimit
  })

  // One active read per call; a failed commit is recorded once from what that read proved.
  const openActive = (hostKey: string, hostId: string): Promise<ShellGenerationRead> =>
    openActiveGeneration(
      { fs, deferred, activeMemo, hostOrder, orphans, commit, resolveActive },
      hostKey,
      hostId
    )

  // Identity comes first: without a host id nothing is hashed, read, committed or written.
  function identifiedRead<T>(
    hostId: string,
    empty: T,
    read: (hostKey: string) => Promise<T>
  ): Promise<T> {
    if (hostId === '') {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[web-shell] generation read without a host id; nothing was read')
      }
      return Promise.resolve(empty)
    }
    return serialize(() => sweep().then(() => read(deriveHostCacheKey(hostId))))
  }

  async function openReusable(hostKey: string, fetching?: MobileWebBundleManifestRead) {
    // Reuse discovery must not clean up another shell's active or staged files.
    const reusable = await keepingAssets(fs, hostRoot(hostKey), fetching, serialize, (kept) =>
      reusableAssetsOfHosts(fs, hostKey, (key) => readActive(key, false), kept)
    )
    reuseSources.set(reusable, reusable)
    return reusable
  }

  // Once per launch, before the first read so every reader sees a stage an earlier launch left; a later sweep would delete stages waiting to commit.
  async function sweep(): Promise<void> {
    if (swept) {
      return
    }
    await sweepStagingRoots(fs, stagingRoot, orphans, (waiting) => {
      // Deferred commits live in memory and a page is often open when the app dies, so the next open commits the stage instead.
      issuedHandles.add(waiting)
      deferred.defer(waiting)
    })
    swept = true
  }

  async function deleteHost(hostKey: string): Promise<void> {
    await dropHostTree(hostKey)
    // Deleting the cache proves no saved version is left, the same outcome as an absent read.
    deferred.retireIncident(hostKey)
    const order = await hostOrder.read()
    if (order.includes(hostKey)) {
      await hostOrder.write(order.filter((key) => key !== hostKey))
    }
  }

  // Serialize across the whole store to order stage/commit/sweep/delete and keep same-build staging writes contiguous.
  let tail: Promise<unknown> =
    options.legacyRootUri === undefined
      ? Promise.resolve()
      : adoptLegacyRoot(fs, options.legacyRootUri).catch(() => undefined)
  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const run = tail.then(operation, operation)
    tail = run.catch(() => undefined)
    return run
  }

  return {
    readActiveGeneration: (hostId) =>
      identifiedRead(hostId, null, async (hostKey) => {
        const read = await openActive(hostKey, hostId)
        return read.resolution === 'resolved' ? read.active : null
      }),
    readShellGeneration: (hostId) =>
      identifiedRead<ShellGenerationRead>(hostId, { resolution: 'unresolved' }, (hostKey) =>
        openActive(hostKey, hostId)
      ),
    ackCommitIncident: (hostKey, id) => deferred.ackIncident(hostKey, id),
    openReusableAssets: (hostKey, fetching) => serialize(() => openReusable(hostKey, fetching)),
    stageGeneration: (hostKey, result, signal, reusable) =>
      serialize(() => stage(hostKey, result, signal, reusable)),
    commitGeneration: (staged) => serialize(() => commitOrClean(staged)),
    // Queued like a commit, so a waiting stage never changes while a commit holds its activation interval.
    deferCommit: (staged, current = () => true) =>
      serialize(async () => {
        const incoming = requireIssuedHandle(staged)
        // A host-cache delete queued ahead may already have removed it; adopting it would later read as a
        // failed commit. Neither case touches the stage already waiting.
        if (!current() || !(await fs.fileExists(joinUri(incoming.directory, MANIFEST_FILE_NAME)))) {
          await orphans.retire(incoming.hostKey, incoming.directory)
          return false
        }
        const replaced = deferred.defer(incoming)
        if (replaced !== null) {
          await orphans.retire(replaced.hostKey, replaced.directory)
        }
        return true
      }),
    holdGeneration: deferred.hold,
    claimUpdate: deferred.claim,
    abortStagedGeneration: (staged) =>
      serialize(async () => {
        const aborted = requireIssuedHandle(staged)
        try {
          await fs.delete(aborted.directory)
        } catch (error) {
          orphans.note(aborted.hostKey, aborted.directory)
          throw error
        }
      }),
    deleteHostCache: (hostKey) => serialize(() => deleteHost(hostKey)),
    recordUpdateFailure: (failure) =>
      serialize(() => recordUpdateFailureIn(fs, failure)).catch(() => undefined),
    readUpdateFailures: () => serialize(() => readUpdateFailureLog(fs)),
    forgetHostUpdateFailures: (hostId) =>
      serialize(() => forgetHostUpdateFailuresIn(fs, hostId)).catch(() => undefined)
  }
}

function requireHostKey(hostKey: string): string {
  if (!isHostCacheKey(hostKey)) {
    throw new Error('generation store was handed something that is not a host cache key')
  }
  return hostKey
}
