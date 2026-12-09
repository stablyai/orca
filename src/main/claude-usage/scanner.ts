import type {
  ClaudeUsageDailyAggregate,
  ClaudeUsageParseResumeState,
  ClaudeUsagePersistedFile,
  ClaudeUsageSession
} from './types'
import { SessionDailyBuilder } from '../usage/reporting/session-daily-builder'
import type { SessionDailyProjection } from '../usage/reporting/session-daily-projection'
import { listClaudeTranscriptFiles } from './transcript-file-discovery'
import {
  getClaudeUsageProcessedFileStat,
  readClaudeUsageScanFile,
  type ClaudeUsageScanFile
} from './transcript-record-parser'
import { buildWorktreeLookup, type ClaudeUsageWorktreeRef } from './worktree-attribution'
import {
  finalizeClaudeSessions,
  mergeClaudeDailyAggregates,
  mergeClaudeSessions
} from './usage-aggregation'
import {
  CLAUDE_USAGE_PROJECTION_VERSION,
  projectClaudeUsageScanFile
} from './transcript-usage-projection'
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

type ClaudeUsageFilePlan = {
  previous: ClaudeUsagePersistedFile | undefined
  reusable: boolean
  resume: ClaudeUsageParseResumeState | null
  /** Bytes a changed file's read covers: its unread suffix when resumed. */
  readBytes: number
}

async function planClaudeUsageFile(
  filePath: string,
  previous: ClaudeUsagePersistedFile | undefined,
  resumable: ReadonlySet<ClaudeUsagePersistedFile>
): Promise<ClaudeUsageFilePlan> {
  const fileInfo = await getClaudeUsageProcessedFileStat(filePath)
  const validProjection =
    previous &&
    Array.isArray(previous.sessions) &&
    Array.isArray(previous.dailyAggregates) &&
    Array.isArray(previous.ownedDedupeKeys) &&
    typeof previous.hasDeferredClaims === 'boolean' &&
    previous.projectionVersion === CLAUDE_USAGE_PROJECTION_VERSION
  const previousId = previous?.physicalFileId ?? previous?.parseResumeState?.physicalFileId
  const reusable = Boolean(
    validProjection &&
    previous.physicalFileId !== undefined &&
    typeof previous.ctimeMs === 'number' &&
    previous.mtimeMs === fileInfo.mtimeMs &&
    previous.size === fileInfo.size &&
    (previous.ctimeMs === undefined || previous.ctimeMs === fileInfo.ctimeMs) &&
    (!previousId || !fileInfo.physicalFileId || previousId === fileInfo.physicalFileId)
  )
  const resume =
    !reusable && validProjection && fileInfo.size > previous.size && resumable.has(previous)
      ? previous.parseResumeState
      : null
  const resumeState = resume && previous?.parseResumeState ? previous.parseResumeState : null
  return {
    previous,
    reusable,
    resume: resumeState,
    readBytes: reusable ? 0 : fileInfo.size - (resumeState?.parsedBytes ?? 0)
  }
}

async function yieldToEventLoop(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

export async function scanClaudeUsageFiles(
  worktrees: ClaudeUsageWorktreeRef[],
  previousProcessedFiles: ClaudeUsagePersistedFile[] = [],
  onFilesScanned?: (count: number) => void,
  profileDirs?: string[],
  verifiedSources?: ClaudeUsageVerifiedSources,
  onCheckpoint?: UsageScanCheckpoint<ClaudeUsagePersistedFile>
): Promise<{
  processedFiles: ClaudeUsagePersistedFile[]
  sessionDaily: SessionDailyProjection
  sessions: ClaudeUsageSession[]
  dailyAggregates: ClaudeUsageDailyAggregate[]
}> {
  const files = await listClaudeTranscriptFiles(profileDirs)
  const normalized = normalizeClaudeUsageSourceFiles(previousProcessedFiles, verifiedSources)
  previousProcessedFiles = normalized.processedFiles
  const previousByPath = new Map(previousProcessedFiles.map((file) => [file.path, file]))
  const worktreeLookup = await buildWorktreeLookup(worktrees)
  const plans = new Map<string, ClaudeUsageFilePlan>()
  for (let index = 0; index < files.length; index += FILE_SCAN_BATCH_SIZE) {
    const batch = files.slice(index, index + FILE_SCAN_BATCH_SIZE)
    const batchPlans = await Promise.all(
      batch.map((path) => planClaudeUsageFile(path, previousByPath.get(path), normalized.resumable))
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
      previous
    )
    const retainedKeys = new Set(projected.ownedDedupeKeys)
    lateOwnerLoss ||= releasedKeys.some((key) => !retainedKeys.has(key))
    projections.set(path, projected)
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
        files.flatMap((path) => projections.get(path) ?? plans.get(path)?.previous ?? [])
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
  const processedFiles: ClaudeUsagePersistedFile[] = []
  const sessionsById = new Map<string, ClaudeUsageSession>()
  const dailyByKey = new Map<string, ClaudeUsageDailyAggregate>()
  const details = new SessionDailyBuilder('claude')
  for (const path of files) {
    const processed = projections.get(path)
    if (processed) {
      processedFiles.push(processed)
      mergeClaudeSessions(sessionsById, processed.sessions)
      mergeClaudeDailyAggregates(dailyByKey, processed.dailyAggregates, false)
      for (const row of processed.dailyAggregates) {
        details.add(row)
      }
    }
  }
  const sessions = finalizeClaudeSessions(sessionsById)
  const dailyAggregates = [...dailyByKey.values()].sort((a, b) =>
    a.day === b.day ? a.projectLabel.localeCompare(b.projectLabel) : a.day.localeCompare(b.day)
  )
  return {
    processedFiles,
    sessions,
    dailyAggregates,
    sessionDaily: details.finish(sessions, dailyAggregates)
  }
}
