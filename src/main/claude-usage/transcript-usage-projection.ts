import type {
  ClaudeUsageAttributedTurn,
  ClaudeUsageDailyAggregate,
  ClaudeUsagePersistedFile,
  ClaudeUsageProcessedFile,
  ClaudeUsageSession,
  ClaudeUsageTokenTotals
} from './types'
import type { ClaudeUsageParsedSourceTurn, ClaudeUsageScanFile } from './transcript-record-parser'
import {
  aggregateClaudeUsage,
  finalizeClaudeSessions,
  mergeClaudeDailyAggregates,
  mergeClaudeSessions
} from './usage-aggregation'
import { attributeClaudeUsageTurns, type ClaudeUsageWorktreeRef } from './worktree-attribution'
import {
  applyTokenCorrection,
  createClaudeUsageTokenCheckpoint,
  maximaTotals,
  restoreEncounterOrder
} from './transcript-token-checkpoint'
import { buildClaudeUsageProjectionIntegrity } from './transcript-projection-integrity'
import {
  deserializeDeferredTokenMaxima,
  serializeDeferredTokenMaxima
} from './deferred-token-maxima'

/** Bump when a change to projected rows needs saved files reparsed. */
const CLAUDE_USAGE_PROJECTION_VERSION = 3

function hasMultipleModels(file: ClaudeUsagePersistedFile): boolean {
  return file.dailyAggregates.some((row) => row.model !== file.dailyAggregates[0].model)
}

export function claudeUsageProjectionMode(
  file: ClaudeUsagePersistedFile
): 'reuse' | 'upgrade' | 'rebuild' {
  if (file.projectionVersion !== CLAUDE_USAGE_PROJECTION_VERSION) {
    return 'rebuild'
  }
  // An older app can still reuse v3, but may have updated the counts without updating model prices.
  return file.modelBreakdownFor !== (file.parseResumeState?.projectionIntegrity ?? 'complete') &&
    hasMultipleModels(file)
    ? 'upgrade'
    : 'reuse'
}

export function sameClaudeSource(
  previous: ClaudeUsagePersistedFile,
  fileInfo: Omit<ClaudeUsageProcessedFile, 'lineCount'>
): boolean {
  const previousId = previous.physicalFileId ?? previous.parseResumeState?.physicalFileId
  return Boolean(
    previous.physicalFileId !== undefined &&
    typeof previous.ctimeMs === 'number' &&
    previous.mtimeMs === fileInfo.mtimeMs &&
    previous.size === fileInfo.size &&
    previous.ctimeMs === fileInfo.ctimeMs &&
    (!previousId || !fileInfo.physicalFileId || previousId === fileInfo.physicalFileId)
  )
}

export function projectedClaudeSessions(file: ClaudeUsagePersistedFile): ClaudeUsageSession[] {
  if (claudeUsageProjectionMode(file) !== 'upgrade') {
    return file.sessions
  }
  // Until the transcript can be read, keep the validated token counts without guessing their prices.
  return file.sessions.map((session) => ({
    ...session,
    locationModelBreakdown: session.locationBreakdown.map((row) => ({ ...row, model: null }))
  }))
}

function retainEncounterOrder(
  order: Map<string, string[]>,
  turns: ClaudeUsageAttributedTurn[]
): void {
  for (const turn of turns) {
    const locations = order.get(turn.sessionId)
    if (!locations) {
      order.set(turn.sessionId, [turn.projectKey])
    } else if (!locations.includes(turn.projectKey)) {
      locations.push(turn.projectKey)
    }
  }
}

function mergeTokenTotals(
  existing: ClaudeUsageTokenTotals | undefined,
  turn: ClaudeUsageTokenTotals
): ClaudeUsageTokenTotals {
  return existing
    ? {
        inputTokens: Math.max(existing.inputTokens, turn.inputTokens),
        outputTokens: Math.max(existing.outputTokens, turn.outputTokens),
        cacheReadTokens: Math.max(existing.cacheReadTokens, turn.cacheReadTokens),
        cacheWriteTokens: Math.max(existing.cacheWriteTokens, turn.cacheWriteTokens),
        cacheWrite1hTokens: Math.max(existing.cacheWrite1hTokens, turn.cacheWrite1hTokens)
      }
    : {
        inputTokens: turn.inputTokens,
        outputTokens: turn.outputTokens,
        cacheReadTokens: turn.cacheReadTokens,
        cacheWriteTokens: turn.cacheWriteTokens,
        cacheWrite1hTokens: turn.cacheWrite1hTokens
      }
}

function maxTurnTokens(
  turn: ClaudeUsageParsedSourceTurn,
  other: ClaudeUsageTokenTotals
): ClaudeUsageParsedSourceTurn {
  const inputTokens = Math.max(turn.inputTokens, other.inputTokens)
  const outputTokens = Math.max(turn.outputTokens, other.outputTokens)
  const cacheReadTokens = Math.max(turn.cacheReadTokens, other.cacheReadTokens)
  const cacheWriteTokens = Math.max(turn.cacheWriteTokens, other.cacheWriteTokens)
  const cacheWrite1hTokens = Math.max(turn.cacheWrite1hTokens, other.cacheWrite1hTokens)
  if (
    inputTokens === turn.inputTokens &&
    outputTokens === turn.outputTokens &&
    cacheReadTokens === turn.cacheReadTokens &&
    cacheWriteTokens === turn.cacheWriteTokens &&
    cacheWrite1hTokens === turn.cacheWrite1hTokens
  ) {
    return turn
  }
  return {
    ...turn,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheWrite1hTokens
  }
}

// A duplicate that raised the owner's totals may no longer be on disk.
function priorTokenMaxima(file: ClaudeUsagePersistedFile): Map<string, ClaudeUsageTokenTotals> {
  const rows = file.parseResumeState?.ownedTokenMaxima
  if (!rows || !file.parseResumeState?.projectionIntegrity) {
    return deserializeDeferredTokenMaxima(file.appliedDeferredMaxima)
  }
  const maxima = new Map<string, ClaudeUsageTokenTotals>()
  for (const [index, key] of file.ownedDedupeKeys.entries()) {
    maxima.set(key, maximaTotals(rows[index]))
  }
  return maxima
}

export async function projectClaudeUsageScanFile(
  read: ClaudeUsageScanFile,
  worktreeLookup: Map<string, ClaudeUsageWorktreeRef>,
  claimKey: (key: string) => boolean,
  previous?: ClaudeUsagePersistedFile,
  deferredMaxima?: ReadonlyMap<string, ClaudeUsageTokenTotals>
): Promise<ClaudeUsagePersistedFile> {
  if (
    previous &&
    !deferredMaxima &&
    ((read.reprojectedPrefix && read.processedFile.size > previous.size) ||
      (sameClaudeSource(previous, read.processedFile) &&
        claudeUsageProjectionMode(previous) === 'upgrade'))
  ) {
    deferredMaxima = priorTokenMaxima(previous)
  }
  const retained = read.resumed ? previous : undefined
  const sessions = new Map<string, ClaudeUsageSession>()
  const daily = new Map<string, ClaudeUsageDailyAggregate>()
  mergeClaudeSessions(sessions, retained?.sessions ?? [])
  mergeClaudeDailyAggregates(daily, retained?.dailyAggregates ?? [])
  const owned = createClaudeUsageTokenCheckpoint(retained)
  const order = new Map(
    retained?.parseResumeState?.encounterOrder.map((entry) => [
      entry.sessionId,
      [...entry.projectKeys]
    ]) ?? []
  )
  let hasDeferredClaims = retained?.hasDeferredClaims ?? false
  const deferredMap = deserializeDeferredTokenMaxima(retained?.deferredTokenMaxima)
  const newTurns: ClaudeUsageParsedSourceTurn[] = []
  for (const rawTurn of read.turns) {
    if (rawTurn.dedupeKey && !claimKey(rawTurn.dedupeKey)) {
      hasDeferredClaims = true
      deferredMap.set(
        rawTurn.dedupeKey,
        mergeTokenTotals(deferredMap.get(rawTurn.dedupeKey), rawTurn)
      )
      continue
    }
    const promoted =
      rawTurn.dedupeKey && deferredMaxima?.has(rawTurn.dedupeKey)
        ? maxTurnTokens(rawTurn, deferredMaxima.get(rawTurn.dedupeKey)!)
        : rawTurn
    if (promoted.dedupeKey && owned.find(promoted.dedupeKey)) {
      const correction = owned.increase(promoted.dedupeKey, promoted)
      if (correction) {
        applyTokenCorrection(correction, sessions, daily)
      }
    } else {
      newTurns.push(promoted)
    }
  }
  const attributed = await attributeClaudeUsageTurns(newTurns, worktreeLookup)
  let attributedIndex = 0
  for (const turn of newTurns) {
    const attribution = Number.isNaN(new Date(turn.timestamp).getTime())
      ? undefined
      : attributed[attributedIndex++]
    if (turn.dedupeKey) {
      owned.append(
        turn.dedupeKey,
        turn,
        attribution
          ? {
              sessionId: attribution.sessionId,
              day: attribution.day,
              model: attribution.model,
              projectKey: attribution.projectKey
            }
          : null
      )
    }
  }
  const appended = aggregateClaudeUsage(attributed)
  mergeClaudeSessions(sessions, appended.sessions)
  mergeClaudeDailyAggregates(daily, appended.dailyAggregates)
  retainEncounterOrder(order, attributed)
  const deferredTokenMaxima = serializeDeferredTokenMaxima(deferredMap)
  const projected: ClaudeUsagePersistedFile = {
    ...read.processedFile,
    sessions: finalizeClaudeSessions(restoreEncounterOrder(sessions, order)),
    dailyAggregates: [...daily.values()].sort((a, b) =>
      a.day === b.day ? a.projectLabel.localeCompare(b.projectLabel) : a.day.localeCompare(b.day)
    ),
    ownedDedupeKeys: owned.ownedDedupeKeys,
    hasDeferredClaims,
    ...(deferredTokenMaxima.length > 0 ? { deferredTokenMaxima } : {}),
    ...(!read.checkpoint && deferredMaxima?.size
      ? { appliedDeferredMaxima: serializeDeferredTokenMaxima(deferredMaxima) }
      : {}),
    projectionVersion: CLAUDE_USAGE_PROJECTION_VERSION,
    parseResumeState: read.checkpoint
      ? {
          ...read.checkpoint,
          lineCount: read.committedLineCount,
          ...owned.finish(),
          encounterOrder: [...order].map(([sessionId, projectKeys]) => ({ sessionId, projectKeys }))
        }
      : null
  }
  if (projected.parseResumeState) {
    projected.parseResumeState.projectionIntegrity = buildClaudeUsageProjectionIntegrity(projected)
  }
  if (hasMultipleModels(projected)) {
    projected.modelBreakdownFor = projected.parseResumeState?.projectionIntegrity ?? 'complete'
  }
  return projected
}
