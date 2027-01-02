import { parseCodexRolloutThreadId } from '../codex/history/rollouts/codex-rollout-thread-id'
import { createUsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import {
  getLegacySourceSkipBytesByPath,
  listCodexSessionFiles,
  yieldToEventLoop
} from './codex-session-file-discovery'
import type { CodexUsageWorktreeRef } from './codex-usage-event-attribution'
import { codexUsageAggregation } from './codex-usage-aggregation'
import {
  codexRolloutReplayStart,
  getProcessedFileInfo,
  parseCodexUsageFile
} from './codex-rollout-file-parse'
import { resolveCodexRolloutResume } from './codex-rollout-resume-state'
import type {
  CodexUsageDailyAggregate,
  CodexUsageParseResumeState,
  CodexUsagePersistedFile,
  CodexUsageSession
} from './types'

import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import {
  createUsageScanCheckpointClock,
  UsageScanReadBudget,
  type UsageScanCheckpoint
} from '../usage/source-input/usage-scan-pacing'

const YIELD_EVERY_FILES = 10
const MAX_SCAN_ATTEMPTS = 5

const { finalizeSessions, mergeSessions, mergeDailyAggregates, sortDailyAggregates } =
  codexUsageAggregation

type CodexRolloutResumePlan = {
  state: CodexUsageParseResumeState
  previous: CodexUsagePersistedFile
}

function orderRolloutsByCreation(paths: string[]): void {
  if (paths.length < 2) {
    return
  }
  const indices: number[] = []
  const rollouts: { path: string; stamp: string }[] = []
  for (const [index, path] of paths.entries()) {
    const stamp = parseCodexRolloutThreadId(path)?.rolloutStamp
    if (stamp) {
      indices.push(index)
      rollouts.push({ path, stamp })
    }
  }
  // Discovery is path-sorted. Keep that order for ties and leave unstamped files in place.
  rollouts.sort((a, b) => (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : 0))
  for (const [i, index] of indices.entries()) {
    paths[index] = rollouts[i].path
  }
}

type CodexUsageScanResult = {
  processedFiles: CodexUsagePersistedFile[]
  sessions: CodexUsageSession[]
  dailyAggregates: CodexUsageDailyAggregate[]
}

export async function scanCodexUsageFiles(
  worktrees: CodexUsageWorktreeRef[],
  previousProcessedFiles: CodexUsagePersistedFile[],
  onFilesScanned?: (count: number) => void,
  onCheckpoint?: UsageScanCheckpoint<CodexUsagePersistedFile>
): Promise<CodexUsageScanResult> {
  let savedFiles = previousProcessedFiles
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await scanListedCodexUsageFiles(
        worktrees,
        savedFiles,
        onFilesScanned,
        async (files) => {
          savedFiles = files
          await onCheckpoint?.(files)
        }
      )
    } catch (error) {
      // Archiving moves a rollout: skipping it would hand the turns it shares to a fork, so list again.
      if (!isDefinitiveAbsence(error) || attempt === MAX_SCAN_ATTEMPTS) {
        throw error
      }
    }
  }
}

async function scanListedCodexUsageFiles(
  worktrees: CodexUsageWorktreeRef[],
  previousProcessedFiles: CodexUsagePersistedFile[],
  onFilesScanned: ((count: number) => void) | undefined,
  onCheckpoint: UsageScanCheckpoint<CodexUsagePersistedFile>
): Promise<CodexUsageScanResult> {
  const files = await listCodexSessionFiles()
  const previousByPath = new Map(previousProcessedFiles.map((file) => [file.path, file]))
  // Share the per-cwd attribution cache across all files in this scan.
  const resolveWorktree = await createUsageWorktreeResolver(worktrees)
  const legacySourceSkipBytesByPath = getLegacySourceSkipBytesByPath(files)

  const currentPaths = new Set(files)
  // Deleted owners release copied records; reparse only forks that deferred those claims.
  const lostOwnerPath = previousProcessedFiles.some(
    (file) =>
      !currentPaths.has(file.path) &&
      Array.isArray(file.ownedEventKeys) &&
      file.ownedEventKeys.length > 0
  )

  const readBytesByPath = new Map<string, number>()
  const reusedByPath = new Map<string, CodexUsagePersistedFile>()
  const resumeByPath = new Map<string, CodexRolloutResumePlan>()
  const pathsToParse: string[] = []
  const STAT_BATCH_SIZE = 16
  for (let start = 0; start < files.length; start += STAT_BATCH_SIZE) {
    const batch = files.slice(start, start + STAT_BATCH_SIZE)
    const infos = await Promise.all(batch.map((filePath) => getProcessedFileInfo(filePath)))
    for (let i = 0; i < batch.length; i += 1) {
      const filePath = batch[i]
      const fileInfo = infos[i]
      const legacySourceSkipBytes = legacySourceSkipBytesByPath.get(filePath) ?? 0
      const previous = previousByPath.get(filePath)
      const mustReclaimDeferred = lostOwnerPath && previous?.hasDeferredClaims !== false
      // Reuse and resume both build on the cached projections, so a record missing them is reparsed.
      const hasReusableRecord =
        previous &&
        codexRolloutReplayStart(previous) === 0 &&
        typeof previous.ctimeMs === 'number' &&
        (typeof previous.physicalFileId === 'string' || previous.physicalFileId === null) &&
        Array.isArray(previous.sessions) &&
        Array.isArray(previous.dailyAggregates)
      const canReuse =
        !mustReclaimDeferred &&
        legacySourceSkipBytes === 0 &&
        previous &&
        hasReusableRecord &&
        previous.mtimeMs === fileInfo.mtimeMs &&
        previous.size === fileInfo.size &&
        previous.ctimeMs === fileInfo.ctimeMs &&
        previous.physicalFileId === fileInfo.physicalFileId &&
        Array.isArray(previous.ownedEventKeys) &&
        typeof previous.hasDeferredClaims === 'boolean'
      if (canReuse) {
        reusedByPath.set(filePath, previous)
      } else {
        // Resume growing rollouts; reclaims and legacy suffix parses require fresh context.
        if (
          !mustReclaimDeferred &&
          legacySourceSkipBytes === 0 &&
          previous &&
          hasReusableRecord &&
          fileInfo.size > previous.size
        ) {
          const state = await resolveCodexRolloutResume(filePath, previous)
          if (state) {
            resumeByPath.set(filePath, { state, previous })
          }
        }
        pathsToParse.push(filePath)
        // Pacing protects the shared disk, so a compressed rollout is charged its on-disk size.
        readBytesByPath.set(
          filePath,
          fileInfo.size -
            Math.max(resumeByPath.get(filePath)?.state.parsedBytes ?? 0, legacySourceSkipBytes)
        )
      }
      onFilesScanned?.(1)
    }
    if ((start + batch.length) % YIELD_EVERY_FILES < batch.length) {
      await yieldToEventLoop()
    }
  }

  // Retained claims take precedence over any newly discovered copies.
  const eventOwnerByKey = new Map<string, string>()
  if (pathsToParse.length > 0 || lostOwnerPath) {
    for (const filePath of files) {
      const retained = previousByPath.get(filePath)
      for (const eventKey of retained?.ownedEventKeys ?? []) {
        // First retained claim wins so conflicting projections stay deterministic.
        if (!eventOwnerByKey.has(eventKey)) {
          eventOwnerByKey.set(eventKey, filePath)
        }
      }
    }
  }

  const parsedByPath = new Map<string, CodexUsagePersistedFile>()
  const readBudget = new UsageScanReadBudget()
  const checkpointDue = createUsageScanCheckpointClock()
  const releasedEventKeys = new Set<string>()
  let lostOwnerKeys = lostOwnerPath
  const parseAndPublish = async (
    filePath: string,
    resume?: CodexRolloutResumePlan
  ): Promise<void> => {
    const previous =
      parsedByPath.get(filePath) ?? reusedByPath.get(filePath) ?? previousByPath.get(filePath)
    const processed = await parseCodexUsageFile(filePath, resolveWorktree, {
      legacySourceSkipBytes: legacySourceSkipBytesByPath.get(filePath) ?? 0,
      resume,
      canClaimEventKey: (eventKey) => {
        const owner = eventOwnerByKey.get(eventKey)
        return owner === undefined || owner === filePath
      },
      commitEventKey: (eventKey) => {
        eventOwnerByKey.set(eventKey, filePath)
      }
    })
    const currentKeys = new Set(processed.ownedEventKeys)
    for (const key of previous?.ownedEventKeys ?? []) {
      if (eventOwnerByKey.get(key) === filePath && !currentKeys.has(key)) {
        // Keep new forks from claiming released events ahead of older cached forks.
        releasedEventKeys.add(key)
        lostOwnerKeys = true
      }
    }
    reusedByPath.delete(filePath)
    parsedByPath.set(filePath, processed)
  }

  // Archived forks sort before active originals by path but rewrite copied turns' timestamps.
  orderRolloutsByCreation(pathsToParse)
  for (const [index, filePath] of pathsToParse.entries()) {
    await parseAndPublish(filePath, resumeByPath.get(filePath))
    await readBudget.consume(readBytesByPath.get(filePath) ?? 0)
    // A pending reclaim must finish first: a checkpoint would erase the lost owner that triggers it.
    if (!lostOwnerKeys && checkpointDue()) {
      // Unparsed files keep their previous record, so ownership matches a scan that stopped here.
      await onCheckpoint(
        files.flatMap(
          (path) =>
            parsedByPath.get(path) ?? reusedByPath.get(path) ?? previousByPath.get(path) ?? []
        )
      )
    }

    // Yield so large histories do not monopolize the scan worker.
    onFilesScanned?.(1)
    if ((index + 1) % YIELD_EVERY_FILES === 0) {
      await yieldToEventLoop()
    }
  }

  // A replaced owner can release records that an unchanged fork previously deferred.
  while (lostOwnerKeys) {
    lostOwnerKeys = false
    for (const key of releasedEventKeys) {
      eventOwnerByKey.delete(key)
    }
    releasedEventKeys.clear()
    const reclaimPaths = files.filter(
      (path) => (parsedByPath.get(path) ?? reusedByPath.get(path))?.hasDeferredClaims
    )
    orderRolloutsByCreation(reclaimPaths)
    for (const [index, filePath] of reclaimPaths.entries()) {
      const current = parsedByPath.get(filePath) ?? reusedByPath.get(filePath)
      await parseAndPublish(filePath)
      onFilesScanned?.(1)
      await readBudget.consume(current?.size ?? 0)
      if ((index + 1) % YIELD_EVERY_FILES === 0) {
        await yieldToEventLoop()
      }
    }
  }

  const processedFiles: CodexUsagePersistedFile[] = []
  const sessionsById = new Map<string, CodexUsageSession>()
  const dailyByKey = new Map<string, CodexUsageDailyAggregate>()
  for (const filePath of files) {
    const processed = reusedByPath.get(filePath) ?? parsedByPath.get(filePath)
    if (!processed) {
      continue
    }
    processedFiles.push(processed)
    mergeSessions(sessionsById, processed.sessions)
    mergeDailyAggregates(dailyByKey, processed.dailyAggregates)
  }

  return {
    processedFiles,
    sessions: finalizeSessions(sessionsById),
    dailyAggregates: sortDailyAggregates(dailyByKey)
  }
}
