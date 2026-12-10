import type {
  ClaudeUsageDailyAggregate,
  ClaudeUsageParseResumeState,
  ClaudeUsagePersistedFile,
  ClaudeUsageSession,
  ClaudeUsageTokenMaxima,
  ClaudeUsageTokenTotals,
  ClaudeUsageTurnProjection
} from './types'
import { addLongContext } from './claude-billable-tokens'
import { estimateCostUsd, longContextTurnTokens } from './claude-model-pricing'

export type ClaudeUsageTokenCorrection = {
  previous: Readonly<ClaudeUsageTokenMaxima>
  updated: Readonly<ClaudeUsageTokenMaxima>
  projection: ClaudeUsageTurnProjection | null
}

type ClaudeUsageTokenCheckpoint = {
  ownedDedupeKeys: string[]
  find: (key: string) => Readonly<ClaudeUsageTokenMaxima> | undefined
  increase: (key: string, turn: ClaudeUsageTokenTotals) => ClaudeUsageTokenCorrection | null
  append: (
    key: string,
    turn: ClaudeUsageTokenTotals,
    projection: ClaudeUsageTurnProjection | null
  ) => void
  finish: () => Pick<ClaudeUsageParseResumeState, 'ownedTokenMaxima' | 'projections'>
}

function projectionKey(projection: ClaudeUsageTurnProjection): string {
  return JSON.stringify([
    projection.sessionId,
    projection.day,
    projection.model,
    projection.projectKey
  ])
}

export function createClaudeUsageTokenCheckpoint(
  previous?: ClaudeUsagePersistedFile
): ClaudeUsageTokenCheckpoint {
  const state = previous?.parseResumeState
  const ownedDedupeKeys = state && previous ? [...previous.ownedDedupeKeys] : []
  const ownedTokenMaxima = [...(state?.ownedTokenMaxima ?? [])]
  const projections = [...(state?.projections ?? [])]
  const indexByKey = new Map<string, number>()
  const projectionIndex = new Map<string, number>()
  if (ownedDedupeKeys.length !== ownedTokenMaxima.length) {
    throw new Error('Claude usage token checkpoint is missing a key or projection.')
  }
  for (let index = 0; index < ownedDedupeKeys.length; index++) {
    const key = ownedDedupeKeys[index]
    const row = ownedTokenMaxima[index]
    if (typeof key !== 'string' || !row || (row[5] !== null && !projections[row[5]])) {
      throw new Error('Claude usage token checkpoint is missing a key or projection.')
    }
    indexByKey.set(key, index)
  }
  for (let index = 0; index < projections.length; index++) {
    projectionIndex.set(projectionKey(projections[index]), index)
  }

  return {
    ownedDedupeKeys,
    find(key) {
      const index = indexByKey.get(key)
      return index === undefined ? undefined : ownedTokenMaxima[index]
    },
    increase(key, turn) {
      const index = indexByKey.get(key)
      const row = index === undefined ? undefined : ownedTokenMaxima[index]
      if (index === undefined || !row) {
        throw new Error('Claude usage token checkpoint is missing an owned turn.')
      }
      const input = Math.max(row[0], turn.inputTokens)
      const output = Math.max(row[1], turn.outputTokens)
      const read = Math.max(row[2], turn.cacheReadTokens)
      const write = Math.max(row[3], turn.cacheWriteTokens)
      const write1h = Math.max(row[4], turn.cacheWrite1hTokens)
      if (
        input === row[0] &&
        output === row[1] &&
        read === row[2] &&
        write === row[3] &&
        write1h === row[4]
      ) {
        return null
      }
      const updated: ClaudeUsageTokenMaxima = [input, output, read, write, write1h, row[5]]
      ownedTokenMaxima[index] = updated
      return {
        previous: row,
        updated,
        projection: row[5] === null ? null : projections[row[5]]
      }
    },
    append(key, turn, projection) {
      let routeIndex: number | null = null
      if (projection) {
        const routeKey = projectionKey(projection)
        routeIndex = projectionIndex.get(routeKey) ?? null
        if (routeIndex === null) {
          routeIndex = projections.length
          projectionIndex.set(routeKey, routeIndex)
          projections.push(projection)
        }
      }
      const row: ClaudeUsageTokenMaxima = [
        turn.inputTokens,
        turn.outputTokens,
        turn.cacheReadTokens,
        turn.cacheWriteTokens,
        turn.cacheWrite1hTokens,
        routeIndex
      ]
      const index = indexByKey.get(key)
      if (index === undefined) {
        indexByKey.set(key, ownedDedupeKeys.length)
        ownedDedupeKeys.push(key)
        ownedTokenMaxima.push(row)
      } else {
        ownedTokenMaxima[index] = row
      }
    },
    finish: () => ({ ownedTokenMaxima, projections })
  }
}

function maximaTotals(row: Readonly<ClaudeUsageTokenMaxima>): ClaudeUsageTokenTotals {
  return {
    inputTokens: row[0],
    outputTokens: row[1],
    cacheReadTokens: row[2],
    cacheWriteTokens: row[3],
    cacheWrite1hTokens: row[4]
  }
}

function dailyKey(day: string, model: string | null, projectKey: string): string {
  return [day, model ?? 'unknown', projectKey].join('::')
}

export function applyTokenCorrection(
  correction: ClaudeUsageTokenCorrection,
  sessions: Map<string, ClaudeUsageSession>,
  daily: Map<string, ClaudeUsageDailyAggregate>
): void {
  const { previous, updated, projection } = correction
  if (!projection) {
    return
  }
  const session = sessions.get(projection.sessionId)
  const location = session?.locationBreakdown.find(
    (entry) => entry.locationKey === projection.projectKey
  )
  const aggregate = daily.get(dailyKey(projection.day, projection.model, projection.projectKey))
  if (!session || !location || !aggregate) {
    throw new Error('Claude usage checkpoint does not match its cached projection.')
  }
  const input = updated[0] - previous[0]
  const output = updated[1] - previous[1]
  const read = updated[2] - previous[2]
  const write = updated[3] - previous[3]
  const write1h = updated[4] - previous[4]
  session.totalInputTokens += input
  session.totalOutputTokens += output
  session.totalCacheReadTokens += read
  session.totalCacheWriteTokens += write
  session.totalCacheWrite1hTokens += write1h
  // A growing turn can cross the long-context threshold; subtract its previous share and add its new one.
  const previousTotals = maximaTotals(previous)
  const updatedTotals = maximaTotals(updated)
  const previousLong = longContextTurnTokens(projection.model, previousTotals)
  const updatedLong = longContextTurnTokens(projection.model, updatedTotals)
  if (location.estimatedCostUsd != null) {
    const previousCost = estimateCostUsd(projection.model, {
      ...previousTotals,
      longContext: previousLong
    })
    const updatedCost = estimateCostUsd(projection.model, {
      ...updatedTotals,
      longContext: updatedLong
    })
    location.estimatedCostUsd =
      previousCost === null || updatedCost === null
        ? null
        : location.estimatedCostUsd + (updatedCost - previousCost)
  }
  for (const target of [location, aggregate]) {
    target.inputTokens += input
    target.outputTokens += output
    target.cacheReadTokens += read
    target.cacheWriteTokens += write
    target.cacheWrite1hTokens += write1h
    addLongContext(target, previousLong, -1)
    addLongContext(target, updatedLong)
  }
  aggregate.zeroCacheReadTurnCount += Number(updated[2] === 0) - Number(previous[2] === 0)
}

export function restoreEncounterOrder(
  sessions: Map<string, ClaudeUsageSession>,
  order: Map<string, string[]>
): Map<string, ClaudeUsageSession> {
  const ordered = new Map<string, ClaudeUsageSession>()
  for (const [sessionId, locations] of order) {
    const session = sessions.get(sessionId)
    if (!session) {
      continue
    }
    const locationIndex = new Map(locations.map((key, index) => [key, index]))
    session.locationBreakdown.sort(
      (a, b) => (locationIndex.get(a.locationKey) ?? 0) - (locationIndex.get(b.locationKey) ?? 0)
    )
    ordered.set(sessionId, session)
  }
  return ordered
}
