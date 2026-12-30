import type { SessionDailyProjection, SessionDailyRow } from './session-daily-projection'
import { sessionDailyBasis, sessionDailyIntegrity } from './session-daily-projection'
import { usageDailyAggregateKey } from '../rollups/usage-rollup-records'

/** Built from deduplicated source projections; no new collection or execution-time writes. */
export class SessionDailyBuilder {
  private readonly sessions: string[] = []
  private readonly sessionIds = new Map<string, number>()
  private readonly dimensions: SessionDailyProjection['dimensions'] = []
  private readonly dimensionIds = new Map<string, number>()
  private readonly rows = new Map<string, number>()
  private readonly columns: number[][]

  constructor(private readonly provider: SessionDailyProjection['provider']) {
    this.columns = Array.from({ length: provider === 'claude' ? 15 : 14 }, () => [])
  }

  add(row: SessionDailyRow): void {
    let session = -1
    if (row.sessionId !== undefined) {
      session = this.sessionIds.get(row.sessionId) ?? this.sessions.length
      if (!this.sessionIds.has(row.sessionId)) {
        this.sessionIds.set(row.sessionId, session)
        this.sessions.push(row.sessionId)
      }
    }
    const key = usageDailyAggregateKey(row, false)
    const dimension = this.dimensionIds.get(key) ?? this.dimensions.length
    if (!this.dimensionIds.has(key)) {
      this.dimensionIds.set(key, dimension)
      const { day, model, projectKey, projectLabel, repoId, worktreeId } = row
      this.dimensions.push({ day, model, projectKey, projectLabel, repoId, worktreeId })
    }
    const values =
      'cacheReadTokens' in row
        ? [
            session,
            dimension,
            row.inputTokens,
            row.outputTokens,
            row.cacheReadTokens,
            row.cacheWriteTokens,
            row.cacheWrite1hTokens,
            row.turnCount,
            row.zeroCacheReadTurnCount,
            Number(!!row.longContext),
            row.longContext?.inputTokens ?? 0,
            row.longContext?.outputTokens ?? 0,
            row.longContext?.cacheReadTokens ?? 0,
            row.longContext?.cacheWriteTokens ?? 0,
            row.longContext?.cacheWrite1hTokens ?? 0
          ]
        : [
            session,
            dimension,
            row.inputTokens,
            row.outputTokens,
            row.cachedInputTokens,
            row.reasoningOutputTokens,
            row.totalTokens,
            row.eventCount,
            Number(row.hasInferredPricing),
            row.longContextInputTokens,
            row.longContextCachedInputTokens,
            row.longContextOutputTokens,
            row.cacheWriteTokens,
            row.longContextCacheWriteTokens
          ]
    const rowKey = `${session}:${dimension}`
    const existing = this.rows.get(rowKey)
    if (existing === undefined) {
      this.rows.set(rowKey, this.columns[0].length)
      for (let index = 0; index < values.length; index++) {
        this.columns[index].push(values[index])
      }
    } else {
      for (let index = 2; index < values.length; index++) {
        const boolean = index === (this.provider === 'claude' ? 9 : 8)
        this.columns[index][existing] = boolean
          ? Math.max(this.columns[index][existing], values[index])
          : this.columns[index][existing] + values[index]
      }
    }
  }

  finish(sessions: readonly unknown[], daily: readonly unknown[]): SessionDailyProjection {
    const rowCount = this.columns[0].length
    const columns = this.columns.map((column) =>
      column.length > 0 && column.every((value) => value === column[0]) ? column[0] : column
    )
    this.rows.clear()
    this.sessionIds.clear()
    this.dimensionIds.clear()
    const projection = {
      version: 1 as const,
      provider: this.provider,
      generation: null,
      basis: sessionDailyBasis(sessions, daily),
      sessions: this.sessions,
      dimensions: this.dimensions,
      rowCount,
      columns
    }
    return { ...projection, integrity: sessionDailyIntegrity(projection) }
  }
}
