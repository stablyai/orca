import { joinUri } from './generation-cache-uri'
import { MANIFEST_FILE_NAME } from './generation-asset-path'
import {
  type DeferredCommits,
  StageCleanupAfterActivationError
} from './generation-deferred-commits'
import { withHostLast, type GenerationHostOrder } from './generation-host-order'
import { dropKeptAssets } from './generation-kept-assets'
import type { OrphanStages } from './generation-orphan-stages'
import type { ActiveGeneration, StagedGeneration } from './generation-store'
import type { GenerationFileSystem } from './generation-store-file-system'

type CommitDeps = {
  fs: GenerationFileSystem
  hostOrder: GenerationHostOrder
  deferred: DeferredCommits
  activeMemo: Map<string, ActiveGeneration>
  orphans: OrphanStages
  hostRoot: (hostKey: string) => string
  generationsRoot: (hostKey: string) => string
  requireIssuedHandle: (staged: StagedGeneration) => StagedGeneration
  beforeHostFilesDeleted?: (hostKey: string) => Promise<void>
  enforceHostLimit: (order: readonly string[]) => Promise<void>
}

// Activation is the manifest proof; everything after it is housekeeping, except that a whole stage must
// never be left where a later launch could adopt it over a newer build.
export function createGenerationCommit(deps: CommitDeps) {
  const { fs, hostOrder, deferred, activeMemo, orphans } = deps

  async function commit(staged: StagedGeneration): Promise<ActiveGeneration> {
    deps.requireIssuedHandle(staged)
    const hostKey = staged.hostKey
    // The stage holds every asset; a kept copy left behind costs only space.
    await dropKeptAssets(fs, deps.hostRoot(hostKey), staged.buildId).catch(() => undefined)
    activeMemo.delete(hostKey)
    const generations = deps.generationsRoot(hostKey)
    const target = joinUri(generations, staged.buildId)
    const active: ActiveGeneration = {
      buildId: staged.buildId,
      directory: target,
      manifest: staged.manifest
    }
    const entries = await fs.list(generations)
    // A build-id directory alone proves nothing; require its activation manifest before reusing it.
    const existing = entries.find((entry) => entry.name === staged.buildId)
    if (
      existing?.isDirectory === true &&
      (await fs.fileExists(joinUri(target, MANIFEST_FILE_NAME)))
    ) {
      // Activation is proven: what follows is housekeeping, except that a whole stage of this build
      // must not be left for a later launch to adopt over a newer one.
      await dropWaitingOlderThan(staged)
      deferred.retireIncident(hostKey)
      // A same-build redownload still updates recency, or an active host could be evicted first.
      await hostOrder.touch(hostKey).catch(() => undefined)
      try {
        await fs.delete(staged.directory)
      } catch {
        throw new StageCleanupAfterActivationError(active)
      }
      return active
    }
    // Leave a legitimate waiting stage in place while an earlier orphan already refuses this build.
    await orphans.requireNone(staged, deferred.waitingFor(hostKey)?.directory ?? null)
    // Any other stage waiting for this host is older than the build committed now.
    const waiting = deferred.drop(hostKey)
    if (waiting !== null && waiting.directory !== staged.directory) {
      await orphans.retire(hostKey, waiting.directory)
    }
    // Verify the stage before deleting live data; aborted/swept handles must not destroy the activation.
    if (!(await fs.fileExists(joinUri(staged.directory, MANIFEST_FILE_NAME)))) {
      throw new Error(`staged generation ${staged.buildId} is no longer on disk`)
    }
    // The waiting stage just dropped may itself have failed to delete; nothing active is deleted past one.
    await orphans.requireNone(staged)
    await deps.beforeHostFilesDeleted?.(hostKey)
    // Delete old generations before rename: a crash then leaves no activation, whereas renaming first can leave two with no way to choose.
    for (const entry of entries) {
      await fs.delete(joinUri(generations, entry.name))
    }
    await fs.createDirectory(generations)
    await fs.moveDirectory(staged.directory, target)
    // Never activate a target without its manifest; a source left in tmp is swept.
    if (!(await fs.fileExists(joinUri(target, MANIFEST_FILE_NAME)))) {
      await fs.delete(target)
      throw new Error(`generation ${staged.buildId} did not carry its manifest through the rename`)
    }
    // Activation is proven; a newer build makes any pending incident's "last working version" untrue.
    deferred.retireIncident(hostKey)
    // Recency and eviction are housekeeping: they may lag until the next open or new-build commit.
    await hostOrder
      .read()
      .then((order) => deps.enforceHostLimit(withHostLast(order, hostKey)))
      .catch(() => undefined)
    return active
  }

  // Same-build reuse keeps the base's drop of an older waiting stage, recorded if its delete fails.
  async function dropWaitingOlderThan(staged: StagedGeneration): Promise<void> {
    const waiting = deferred.drop(staged.hostKey)
    if (waiting !== null && waiting.directory !== staged.directory) {
      await orphans.retire(staged.hostKey, waiting.directory)
    }
  }

  // A failed reuse cleanup counts as committed; any other failure keeps the old build.
  // A refused or failed foreground stage is retired before the original error surfaces: left whole in
  // tmp, a later launch would adopt it, possibly over a build committed in between.
  async function commitOrClean(staged: StagedGeneration): Promise<ActiveGeneration> {
    deps.requireIssuedHandle(staged)
    try {
      return await commit(staged)
    } catch (error) {
      await orphans.retire(staged.hostKey, staged.directory)
      if (error instanceof StageCleanupAfterActivationError) {
        return error.active
      }
      throw error
    }
  }

  return { commit, commitOrClean }
}
