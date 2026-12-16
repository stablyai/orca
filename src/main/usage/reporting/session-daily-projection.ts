import { createHash } from 'node:crypto'
import type { ClaudeUsageDailyAggregate } from '../../claude-usage/types'
import type { CodexUsageDailyAggregate } from '../../codex-usage/types'
import { usageDailyAggregateKey } from '../rollups/usage-rollup-records'

export type SessionDailyRow = ClaudeUsageDailyAggregate | CodexUsageDailyAggregate
type Dimension = Pick<
  SessionDailyRow,
  'day' | 'model' | 'projectKey' | 'projectLabel' | 'repoId' | 'worktreeId'
>
type Column = number | number[]
type ScanGeneration = { lastScanStartedAt: number | null; lastScanCompletedAt: number | null }

export type SessionDailyProjection = {
  version: 1
  provider: 'claude' | 'codex'
  basis: string
  integrity: string
  generation: ScanGeneration | null
  sessions: string[]
  dimensions: Dimension[]
  rowCount: number
  columns: Column[]
}

export function sessionDailyBasis(sessions: readonly unknown[], daily: readonly unknown[]): string {
  return createHash('sha256')
    .update(JSON.stringify([sessions, daily]))
    .digest('hex')
}

export function sessionDailyIntegrity(
  projection: Omit<SessionDailyProjection, 'integrity'>
): string {
  const { version, provider, basis, sessions, dimensions, rowCount, columns, generation } =
    projection
  return createHash('sha256')
    .update(
      JSON.stringify([
        version,
        provider,
        basis,
        sessions,
        dimensions,
        rowCount,
        columns,
        generation
      ])
    )
    .digest('hex')
}

export function sessionDailyValue(
  projection: SessionDailyProjection,
  column: number,
  row: number
): number {
  const values = projection.columns[column]
  return typeof values === 'number' ? values : values[row]
}

export function sealSessionDailyProjection(
  projection: SessionDailyProjection,
  generation: ScanGeneration
): SessionDailyProjection {
  const sealed = {
    ...projection,
    generation: {
      lastScanStartedAt: generation.lastScanStartedAt,
      lastScanCompletedAt: generation.lastScanCompletedAt
    }
  }
  return { ...sealed, integrity: sessionDailyIntegrity(sealed) }
}

export function sessionDailyRow(projection: SessionDailyProjection, row: number): SessionDailyRow {
  const value = (column: number) => sessionDailyValue(projection, column, row)
  const dimension = projection.dimensions[value(1)]
  const common = {
    ...dimension,
    sessionId: projection.sessions[value(0)],
    inputTokens: value(2),
    outputTokens: value(3)
  }
  if (projection.provider === 'codex') {
    return {
      ...common,
      cachedInputTokens: value(4),
      reasoningOutputTokens: value(5),
      totalTokens: value(6),
      eventCount: value(7),
      hasInferredPricing: value(8) === 1,
      longContextInputTokens: value(9),
      longContextCachedInputTokens: value(10),
      longContextOutputTokens: value(11)
    }
  }
  return {
    ...common,
    cacheReadTokens: value(4),
    cacheWriteTokens: value(5),
    cacheWrite1hTokens: value(6),
    turnCount: value(7),
    zeroCacheReadTurnCount: value(8),
    ...(value(9) === 1
      ? {
          longContext: {
            inputTokens: value(10),
            outputTokens: value(11),
            cacheReadTokens: value(12),
            cacheWriteTokens: value(13),
            cacheWrite1hTokens: value(14)
          }
        }
      : {})
  }
}

/** Invalid or stale derived details leave the canonical Stats aggregates readable. */
export function validSessionDailyProjection(
  projection: SessionDailyProjection | undefined,
  provider: SessionDailyProjection['provider'],
  sessions: readonly unknown[],
  daily: readonly unknown[],
  generation: ScanGeneration | null = null
): SessionDailyProjection | undefined {
  if (!projection) {
    return undefined
  }
  try {
    if (
      projection.generation?.lastScanStartedAt !== generation?.lastScanStartedAt ||
      projection.generation?.lastScanCompletedAt !== generation?.lastScanCompletedAt
    ) {
      return undefined
    }
    const width = provider === 'claude' ? 15 : 12
    if (
      projection.version !== 1 ||
      projection.provider !== provider ||
      !Number.isSafeInteger(projection.rowCount) ||
      projection.rowCount < 0 ||
      !Array.isArray(projection.columns) ||
      projection.columns.length !== width ||
      !Array.isArray(projection.sessions) ||
      !projection.sessions.every((id) => typeof id === 'string') ||
      !Array.isArray(projection.dimensions)
    ) {
      return undefined
    }
    if (
      projection.rowCount > 1 &&
      !Array.isArray(projection.columns[0]) &&
      !Array.isArray(projection.columns[1])
    ) {
      return undefined
    }
    const coarseKeys = new Set(
      daily.map((row) => {
        if (
          !row ||
          typeof row !== 'object' ||
          !('day' in row) ||
          !('model' in row) ||
          !('projectKey' in row)
        ) {
          return ''
        }
        return JSON.stringify([row.day, row.model, row.projectKey, null])
      })
    )
    if (
      !projection.dimensions.every((dimension) =>
        coarseKeys.has(usageDailyAggregateKey(dimension, false))
      )
    ) {
      return undefined
    }
    if (
      !projection.dimensions.every(
        (item) =>
          item &&
          typeof item.day === 'string' &&
          typeof item.projectKey === 'string' &&
          typeof item.projectLabel === 'string' &&
          (item.model === null || typeof item.model === 'string') &&
          (item.repoId === null || typeof item.repoId === 'string') &&
          (item.worktreeId === null || typeof item.worktreeId === 'string')
      )
    ) {
      return undefined
    }
    for (let index = 0; index < width; index++) {
      const column = projection.columns[index]
      const values = typeof column === 'number' ? [column] : column
      if (
        !Array.isArray(values) ||
        (typeof column !== 'number' && values.length !== projection.rowCount)
      ) {
        return undefined
      }
      if (!values.every((value) => Number.isFinite(value) && value >= (index === 0 ? -1 : 0))) {
        return undefined
      }
      if (
        index < 2 &&
        !values.every(
          (value) =>
            Number.isInteger(value) &&
            value < (index === 0 ? projection.sessions.length : projection.dimensions.length)
        )
      ) {
        return undefined
      }
    }
    return projection.basis === sessionDailyBasis(sessions, daily) &&
      projection.integrity === sessionDailyIntegrity(projection)
      ? projection
      : undefined
  } catch {
    return undefined
  }
}
