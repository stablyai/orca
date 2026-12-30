import type {
  ClaudeUsageAttributedTurn,
  ClaudeUsageDailyAggregate,
  ClaudeUsagePersistedFile,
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
  restoreEncounterOrder
} from './transcript-token-checkpoint'
import { buildClaudeUsageProjectionIntegrity } from './transcript-projection-integrity'
import { isValidDeferredTokenMax, serializeDeferredTokenMaxima } from './deferred-token-maxima'

/** Bump when a change to projected rows needs saved files reparsed (v5: tokens per model). */
export const CLAUDE_USAGE_PROJECTION_VERSION = 5
/** v4 rows only lack that split, so a file is read again only once it grows. Drop on the next bump. */
export const CLAUDE_USAGE_UNSPLIT_PROJECTION_VERSION = 4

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
    sessionId: turn.sessionId,
    timestamp: turn.timestamp,
    model: turn.model,
    cwd: turn.cwd,
    gitBranch: turn.gitBranch,
    dedupeKey: turn.dedupeKey,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheWrite1hTokens
  } satisfies Record<keyof ClaudeUsageParsedSourceTurn, unknown> & ClaudeUsageParsedSourceTurn
}

export async function projectClaudeUsageScanFile(
  read: ClaudeUsageScanFile,
  worktreeLookup: Map<string, ClaudeUsageWorktreeRef>,
  timeZone: string,
  claimKey: (key: string) => boolean,
  previous?: ClaudeUsagePersistedFile,
  deferredMaxima?: ReadonlyMap<string, ClaudeUsageTokenTotals>
): Promise<ClaudeUsagePersistedFile> {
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
  const deferredMap = new Map<string, ClaudeUsageTokenTotals>()
  for (const row of retained?.deferredTokenMaxima ?? []) {
    if (!isValidDeferredTokenMax(row)) {
      continue
    }
    deferredMap.set(row[0], {
      inputTokens: row[1],
      outputTokens: row[2],
      cacheReadTokens: row[3],
      cacheWriteTokens: row[4],
      cacheWrite1hTokens: row[5]
    })
  }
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
    // attributeClaudeUsageTurns drops only invalid timestamps; valid ones align in order without re-parsing Date.
    const next = attributed[attributedIndex]
    const attribution =
      next !== undefined &&
      next.timestamp === turn.timestamp &&
      next.sessionId === turn.sessionId &&
      next.cwd === turn.cwd &&
      next.model === turn.model
        ? attributed[attributedIndex++]
        : undefined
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
  if (attributedIndex !== attributed.length) {
    throw new Error('Claude usage attribution alignment mismatch.')
  }
  const appended = aggregateClaudeUsage(attributed)
  mergeClaudeSessions(sessions, appended.sessions)
  mergeClaudeDailyAggregates(daily, appended.dailyAggregates)
  retainEncounterOrder(order, attributed)
  const deferredTokenMaxima = serializeDeferredTokenMaxima(deferredMap)
  const ownedCheckpoint = read.checkpoint ? owned.finish() : null
  const parseResumeState: ClaudeUsagePersistedFile['parseResumeState'] =
    read.checkpoint && ownedCheckpoint
      ? {
          parsedBytes: read.checkpoint.parsedBytes,
          boundaryDigest: read.checkpoint.boundaryDigest,
          headDigest: read.checkpoint.headDigest,
          physicalFileId: read.checkpoint.physicalFileId,
          lineCount: read.committedLineCount,
          ownedTokenMaxima: ownedCheckpoint.ownedTokenMaxima,
          projections: ownedCheckpoint.projections,
          encounterOrder: [...order].map(([sessionId, projectKeys]) => ({
            sessionId,
            projectKeys
          })),
          projectionIntegrity: undefined
        }
      : null
  const projected: ClaudeUsagePersistedFile = {
    path: read.processedFile.path,
    mtimeMs: read.processedFile.mtimeMs,
    size: read.processedFile.size,
    lineCount: read.processedFile.lineCount,
    ...(read.processedFile.physicalFileId !== undefined
      ? { physicalFileId: read.processedFile.physicalFileId }
      : {}),
    ...(read.processedFile.ctimeMs !== undefined ? { ctimeMs: read.processedFile.ctimeMs } : {}),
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
    projectionTimeZone: timeZone,
    parseResumeState
  }
  if (parseResumeState) {
    parseResumeState.projectionIntegrity = buildClaudeUsageProjectionIntegrity(projected)
  }
  return projected
}
