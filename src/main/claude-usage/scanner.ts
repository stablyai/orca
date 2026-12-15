import { planClaudeUsageFile, type ClaudeUsageFilePlan } from './claude-usage-file-plan'
import type {
  ClaudeUsageDailyAggregate,
  ClaudeUsagePersistedFile,
  ClaudeUsageSession
} from './types'
import { listClaudeTranscriptFiles } from './transcript-file-discovery'
import {
  createUsageAccountAttribution,
  createUsageAccountRootResolver,
  type UsageAccountRoot
} from '../usage/usage-account-attribution'
import { readClaudeUsageScanFile, type ClaudeUsageScanFile } from './transcript-record-parser'
import { buildWorktreeLookup, type ClaudeUsageWorktreeRef } from './worktree-attribution'
import {
  finalizeClaudeSessions,
  mergeClaudeDailyAggregates,
  mergeClaudeSessions
} from './usage-aggregation'
import { projectClaudeUsageScanFile } from './transcript-usage-projection'
import { reconcileDeferredClaudeTokenMaxima } from './deferred-token-maxima'
import {
  normalizeClaudeUsageSourceFiles,
  type ClaudeUsageVerifiedSources
} from './persisted-projection-validation'

import {
  createUsageScanCheckpointClock,
  UsageScanReadBudget,
  type UsageScanCheckpoint
} from '../usage/source-input/usage-scan-pacing'

const FILE_SCAN_BATCH_SIZE = 4

async function yieldToEventLoop(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

export async function scanClaudeUsageFiles(
  worktrees: ClaudeUsageWorktreeRef[],
  previousProcessedFiles: ClaudeUsagePersistedFile[] = [],
  onFilesScanned?: (count: number) => void,
  profileDirs?: string[],
  verifiedSources?: ClaudeUsageVerifiedSources,
  accountRoots: UsageAccountRoot[] = [],
  reuseProjections = true,
  onCheckpoint?: UsageScanCheckpoint<ClaudeUsagePersistedFile>
): Promise<{
  processedFiles: ClaudeUsagePersistedFile[]
  sessions: ClaudeUsageSession[]
  dailyAggregates: ClaudeUsageDailyAggregate[]
}> {
  const files = await listClaudeTranscriptFiles(profileDirs)
  const normalized = normalizeClaudeUsageSourceFiles(previousProcessedFiles, verifiedSources)
  previousProcessedFiles = normalized.processedFiles
  const previousByPath = new Map(previousProcessedFiles.map((file) => [file.path, file]))
  const accountAttribution = createUsageAccountAttribution(
    previousProcessedFiles.map((file) => ({
      keys: file.ownedDedupeKeys ?? [],
      accountIds: file.ownedAccountIds
    }))
  )
  const resolveAccount = createUsageAccountRootResolver(accountRoots)
  const sourceAccounts = new Map<string, string | null>()
  const worktreeLookup = await buildWorktreeLookup(worktrees)
  const plans = new Map<string, ClaudeUsageFilePlan>()
  for (let index = 0; index < files.length; index += FILE_SCAN_BATCH_SIZE) {
    const batch = files.slice(index, index + FILE_SCAN_BATCH_SIZE)
    const batchPlans = await Promise.all(
      batch.map(async (path) => {
        sourceAccounts.set(path, await resolveAccount(path))
        return planClaudeUsageFile(
          path,
          previousByPath.get(path),
          normalized.resumable,
          reuseProjections
        )
      })
    )
    for (const [offset, plan] of batchPlans.entries()) {
      plans.set(batch[offset], plan)
    }
    onFilesScanned?.(batch.length)
    if (index + batch.length < files.length) {
      await yieldToEventLoop()
    }
  }
  const lostOwner = previousProcessedFiles.some(
    (previous) => previous.ownedDedupeKeys?.length > 0 && !plans.has(previous.path)
  )
  const ownerByKey = new Map<string, string>()
  const projections = new Map<string, ClaudeUsagePersistedFile>()
  const dirtyPaths = new Set<string>()
  const dirtyFullReadOwners = new Set<string>()
  for (const path of files) {
    const plan = plans.get(path)!
    const previousKeys = plan.previous?.ownedDedupeKeys
    for (const key of Array.isArray(previousKeys) ? previousKeys : []) {
      if (!ownerByKey.has(key)) {
        ownerByKey.set(key, path)
      }
    }
    if (plan.reusable && plan.previous) {
      projections.set(path, plan.previous)
      if (plan.previous.deferredReconcilePending) {
        dirtyPaths.add(path)
        if (plan.previous.ownedDedupeKeys.length > 0) {
          dirtyFullReadOwners.add(path)
        }
      }
    }
  }
  let lateOwnerLoss = lostOwner
  const publishRead = async (
    path: string,
    read: ClaudeUsageScanFile,
    previous?: ClaudeUsagePersistedFile
  ): Promise<void> => {
    const releasedKeys: string[] = []
    if (!read.resumed) {
      const previousKeys = previous?.ownedDedupeKeys
      for (const key of Array.isArray(previousKeys) ? previousKeys : []) {
        if (ownerByKey.get(key) === path) {
          ownerByKey.delete(key)
          releasedKeys.push(key)
        }
      }
    }
    const projected = await projectClaudeUsageScanFile(
      read,
      worktreeLookup,
      (key) => {
        const owner = ownerByKey.get(key)
        if (owner !== undefined && owner !== path) {
          return false
        }
        ownerByKey.set(key, path)
        return true
      },
      previous,
      undefined,
      (key) =>
        key
          ? accountAttribution.observe(key, sourceAccounts.get(path) ?? null)
          : previous
            ? null
            : (sourceAccounts.get(path) ?? null)
    )
    const retainedKeys = new Set(projected.ownedDedupeKeys)
    lateOwnerLoss ||= releasedKeys.some((key) => !retainedKeys.has(key))
    projections.set(path, projected)
    dirtyPaths.add(path)
    if (
      (!read.resumed || previous?.deferredReconcilePending) &&
      projected.ownedDedupeKeys.length > 0
    ) {
      dirtyFullReadOwners.add(path)
    }
  }
  const changed = files.filter((path) => !plans.get(path)?.reusable)
  const readBudget = new UsageScanReadBudget()
  const checkpointDue = createUsageScanCheckpointClock()
  for (let index = 0; index < changed.length; index += FILE_SCAN_BATCH_SIZE) {
    const batch = changed.slice(index, index + FILE_SCAN_BATCH_SIZE)
    const reads = await Promise.all(
      batch.map((path) => readClaudeUsageScanFile(path, plans.get(path)?.resume))
    )
    for (const [offset, path] of batch.entries()) {
      await publishRead(path, reads[offset], plans.get(path)?.previous)
    }
    onFilesScanned?.(batch.length)
    await readBudget.consume(
      batch.reduce((sum, path) => sum + (plans.get(path)?.readBytes ?? 0), 0)
    )
    // A pending reclaim must finish first: a checkpoint would erase the lost owner that triggers it.
    if (onCheckpoint && !lateOwnerLoss && checkpointDue()) {
      // Unread files keep their previous record, so ownership matches a scan that stopped here.
      await onCheckpoint(
        files.flatMap((path) => {
          const entry = projections.get(path) ?? plans.get(path)?.previous
          if (!entry) {
            return []
          }
          return dirtyPaths.has(path) &&
            (entry.ownedDedupeKeys.length > 0 || (entry.deferredTokenMaxima?.length ?? 0) > 0)
            ? [{ ...entry, deferredReconcilePending: true }]
            : [entry]
        })
      )
    }
    if (index + batch.length < changed.length) {
      await yieldToEventLoop()
    }
  }
  // A planned owner can rotate during its read; previously deferred files must then reclaim.
  while (lateOwnerLoss) {
    lateOwnerLoss = false
    for (const path of files) {
      const previous = projections.get(path)
      if (!previous?.hasDeferredClaims) {
        continue
      }
      await publishRead(path, await readClaudeUsageScanFile(path), previous)
      onFilesScanned?.(1)
      await readBudget.consume(previous.size)
    }
  }
  for (const path of files) {
    const current = projections.get(path)
    if (
      current &&
      accountAttribution.needsReprojection({
        keys: current.ownedDedupeKeys,
        accountIds: current.ownedAccountIds
      })
    ) {
      await publishRead(path, await readClaudeUsageScanFile(path), current)
      onFilesScanned?.(1)
      await readBudget.consume(current.size)
    }
  }
  // Coalesce deferred maxima only for changed or checkpoint-interrupted files, then update each affected owner once.
  await reconcileDeferredClaudeTokenMaxima({
    projections,
    ownerByKey,
    dirtyPaths,
    dirtyFullReadOwners,
    reprojectSmallOwner: async (ownerPath, ownerProjection, updates) => {
      let ownerRead: ClaudeUsageScanFile
      try {
        ownerRead = await readClaudeUsageScanFile(ownerPath)
      } catch {
        return 'failed'
      }
      const rereadKeys = new Set<string>()
      for (const turn of ownerRead.turns) {
        if (turn.dedupeKey) {
          rereadKeys.add(turn.dedupeKey)
        }
      }
      // If the owner dropped a key before this re-read, keep the prior stat so the next scan reclaims it.
      if (ownerProjection.ownedDedupeKeys.some((key) => !rereadKeys.has(key))) {
        return 'failed'
      }
      const reprojected = await projectClaudeUsageScanFile(
        ownerRead,
        worktreeLookup,
        (key) => {
          const owner = ownerByKey.get(key)
          if (owner !== undefined && owner !== ownerPath) {
            return false
          }
          ownerByKey.set(key, ownerPath)
          return true
        },
        undefined,
        updates,
        (key) =>
          key
            ? accountAttribution.observe(key, sourceAccounts.get(ownerPath) ?? null)
            : (sourceAccounts.get(ownerPath) ?? null)
      )
      // If the owner grew with new deferred rows before this re-read, reconcile them on the next scan.
      const hasNewDeferred = Boolean(
        reprojected.deferredTokenMaxima?.length &&
        (reprojected.size !== ownerProjection.size ||
          reprojected.mtimeMs !== ownerProjection.mtimeMs)
      )
      projections.set(
        ownerPath,
        hasNewDeferred ? { ...reprojected, deferredReconcilePending: true } : reprojected
      )
      onFilesScanned?.(1)
      await readBudget.consume(ownerProjection.size)
      return hasNewDeferred ? 'pending' : 'ok'
    }
  })
  const processedFiles: ClaudeUsagePersistedFile[] = []
  const sessionsById = new Map<string, ClaudeUsageSession>()
  const dailyByKey = new Map<string, ClaudeUsageDailyAggregate>()
  for (const path of files) {
    const processed = projections.get(path)
    if (processed) {
      processedFiles.push(processed)
      mergeClaudeSessions(sessionsById, processed.sessions)
      mergeClaudeDailyAggregates(dailyByKey, processed.dailyAggregates)
    }
  }
  return {
    processedFiles,
    sessions: finalizeClaudeSessions(sessionsById),
    dailyAggregates: [...dailyByKey.values()].sort((a, b) =>
      a.day === b.day ? a.projectLabel.localeCompare(b.projectLabel) : a.day.localeCompare(b.day)
    )
  }
}
