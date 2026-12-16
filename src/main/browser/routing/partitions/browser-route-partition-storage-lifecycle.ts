import { join } from 'node:path'
import type { BrowserRoutePartitionBinding } from './browser-route-partition-binding-file'
import {
  isBrowserRoutePartitionRetiring,
  runSerializedRoutePartitionRetirement
} from './browser-route-partition-retirement-gate'

const PERSIST_PARTITION_PREFIX = 'persist:'

export type BrowserRoutePartitionStorageDependencies = {
  bindings: {
    listBindings(): ReadonlyMap<string, BrowserRoutePartitionBinding>
    remove(partitions: readonly string[]): number
  }
  partitionDataRoot: string
  /** True while any owner retains the partition. */
  isPartitionLive(partition: string): boolean
  clearPartitionStorage(partition: string): Promise<void>
  removePartitionDirectory(directory: string): Promise<void>
  /** After retirement settles: partitions this release tried to clear may be restored again. */
  releaseRetiredPartitions?(partitions: readonly string[]): void
  completePartitionCleanup?(partition: string): Promise<void>
}

export type BrowserRoutePartitionStorageRelease = {
  clearedPartitions: string[]
  /** Skipped live partitions can be retried after teardown. */
  livePartitions: string[]
  removedBindings: number
  failures: unknown[]
}

// Transient transport loss must not trigger storage destruction.
export async function releaseBrowserRoutePartitionStorage(
  dependencies: BrowserRoutePartitionStorageDependencies,
  partitions: readonly string[]
): Promise<BrowserRoutePartitionStorageRelease> {
  const clearedPartitions: string[] = []
  const livePartitions: string[] = []
  const failures: unknown[] = []
  let removedBindings = 0

  const uniquePartitions = [...new Set(partitions)]
  const retiringPartitions: string[] = []
  for (const partition of uniquePartitions) {
    if (!isBrowserRoutePartitionRetiring(partition) && dependencies.isPartitionLive(partition)) {
      livePartitions.push(partition)
      continue
    }
    retiringPartitions.push(partition)
  }

  if (retiringPartitions.length === 0) {
    return { clearedPartitions, livePartitions, removedBindings, failures }
  }

  let pendingCleanup = retiringPartitions.length
  const readyForRemoval: string[] = []
  const becameLiveAtCommit = new Set<string>()
  let commitFailed = false
  let resolveCommit!: () => void
  const commitReady = new Promise<void>((resolve) => {
    resolveCommit = resolve
  })

  const settleCleanupPhase = (): void => {
    pendingCleanup -= 1
    if (pendingCleanup !== 0) {
      return
    }
    try {
      if (readyForRemoval.length > 0) {
        const stillIdle: string[] = []
        for (const partition of readyForRemoval) {
          if (dependencies.isPartitionLive(partition)) {
            livePartitions.push(partition)
            becameLiveAtCommit.add(partition)
          } else {
            stillIdle.push(partition)
          }
        }
        if (stillIdle.length > 0) {
          // Hold cleared slots until the release settles so staggered cleanups still do one durable
          // binding-store write; multi-partition releases retire deleted or orphaned scopes.
          removedBindings += dependencies.bindings.remove(stillIdle)
          clearedPartitions.push(...stillIdle)
        }
      }
    } catch (error) {
      commitFailed = true
      failures.push(error)
    } finally {
      resolveCommit()
    }
  }

  // Claim retirement slots synchronously before awaiting so admissions serialize after cleanup.
  const tasks = retiringPartitions.map((partition) =>
    runSerializedRoutePartitionRetirement(
      partition,
      async () => {
        let settled = false
        const markSettled = (): void => {
          if (!settled) {
            settled = true
            settleCleanupPhase()
          }
        }
        let attemptedClear = false
        try {
          if (dependencies.isPartitionLive(partition)) {
            livePartitions.push(partition)
            return 'live'
          }
          attemptedClear = true
          // Clear through Chromium first so a warm session cannot rewrite the directory.
          await dependencies.clearPartitionStorage(partition)
          if (dependencies.isPartitionLive(partition)) {
            livePartitions.push(partition)
            return 'aborted'
          }
          await dependencies.removePartitionDirectory(partitionDirectory(dependencies, partition))
          if (dependencies.isPartitionLive(partition)) {
            livePartitions.push(partition)
            return 'aborted'
          }
          readyForRemoval.push(partition)
          markSettled()
          await commitReady
          if (becameLiveAtCommit.has(partition)) {
            return 'aborted'
          }
          if (commitFailed) {
            return 'failed'
          }
          await dependencies.completePartitionCleanup?.(partition)
          return 'cleared'
        } catch (error) {
          failures.push(error)
          return attemptedClear ? 'failed' : 'live'
        } finally {
          markSettled()
        }
      },
      () => dependencies.releaseRetiredPartitions?.([partition])
    ).then(() => {})
  )

  await Promise.all(tasks)
  return { clearedPartitions, livePartitions, removedBindings, failures }
}

// Disconnected owners retain their storage scopes; only missing or legacy scopes are collectible.
export function findOrphanedBrowserRoutePartitions(
  dependencies: Pick<BrowserRoutePartitionStorageDependencies, 'bindings' | 'isPartitionLive'>,
  liveStorageScopes: ReadonlySet<string>
): string[] {
  const orphans: string[] = []
  for (const [partition, binding] of dependencies.bindings.listBindings()) {
    if (dependencies.isPartitionLive(partition)) {
      continue
    }
    if (binding.storageScope === null || !liveStorageScopes.has(binding.storageScope)) {
      orphans.push(partition)
    }
  }
  return orphans
}

export function findBrowserRoutePartitionsForStorageScope(
  dependencies: Pick<BrowserRoutePartitionStorageDependencies, 'bindings'>,
  storageScope: string
): string[] {
  return [...dependencies.bindings.listBindings()]
    .filter(([, binding]) => binding.storageScope === storageScope)
    .map(([partition]) => partition)
}

export function partitionDirectory(
  dependencies: Pick<BrowserRoutePartitionStorageDependencies, 'partitionDataRoot'>,
  partition: string
): string {
  return join(dependencies.partitionDataRoot, partition.slice(PERSIST_PARTITION_PREFIX.length))
}
