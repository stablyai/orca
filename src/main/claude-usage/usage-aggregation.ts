import type {
  ClaudeUsageAttributedTurn,
  ClaudeUsageDailyAggregate,
  ClaudeUsageLocationBreakdown,
  ClaudeUsageSession
} from './types'
import {
  addBillableTokens,
  addLongContext,
  NO_TOKENS,
  type ClaudeBillableTokens
} from './claude-billable-tokens'
import { longContextTurnTokens } from './claude-model-pricing'

function cloneClaudeTokens<T extends ClaudeBillableTokens>(location: T): T {
  return location.longContext
    ? { ...location, longContext: { ...location.longContext } }
    : { ...location }
}

function cloneClaudeSession(session: ClaudeUsageSession): ClaudeUsageSession {
  return {
    ...session,
    locationBreakdown: session.locationBreakdown.map(cloneClaudeTokens),
    ...(session.locationModelBreakdown && {
      locationModelBreakdown: session.locationModelBreakdown.map(cloneClaudeTokens)
    })
  }
}

function addModelUsage(
  session: ClaudeUsageSession,
  model: string | null,
  tokens: ClaudeBillableTokens & { worktreeId: string | null }
): void {
  // Until a second model appears, the location totals already describe every turn.
  if (!session.locationModelBreakdown) {
    session.locationModelBreakdown = []
    for (const location of session.locationBreakdown) {
      addModelUsage(session, session.model, location)
    }
  }
  const { worktreeId } = tokens
  const prior = session.locationModelBreakdown.find(
    (row) => row.model === model && row.worktreeId === worktreeId
  )
  if (prior) {
    Object.assign(prior, addBillableTokens(prior, tokens))
  } else {
    session.locationModelBreakdown.push({
      model,
      worktreeId,
      ...addBillableTokens(NO_TOKENS, tokens)
    })
  }
}

function mergeSessionMetadata(
  target: ClaudeUsageSession,
  source: ClaudeUsageSession | ClaudeUsageAttributedTurn
): void {
  const turn = 'timestamp' in source
  const first = turn ? source.timestamp : source.firstTimestamp
  const last = turn ? source.timestamp : source.lastTimestamp
  const modelAt = turn ? source.timestamp : (source.modelTimestamp ?? last)
  let knownAt = target.modelTimestamp ?? target.lastTimestamp
  if (source.model !== null && (target.model === null || modelAt > knownAt)) {
    target.model = source.model
    knownAt = modelAt
  }
  if (first < target.firstTimestamp) {
    target.firstTimestamp = first
  }
  if (last > target.lastTimestamp) {
    target.lastTimestamp = last
    target.lastCwd = turn ? source.cwd : source.lastCwd
    target.lastGitBranch = turn ? source.gitBranch : source.lastGitBranch
  }
  if (target.model !== null && knownAt !== target.lastTimestamp) {
    target.modelTimestamp = knownAt
  } else if (target.modelTimestamp !== undefined) {
    delete target.modelTimestamp
  }
}

export function mergeClaudeSessions(
  target: Map<string, ClaudeUsageSession>,
  sessions: ClaudeUsageSession[]
): void {
  for (const session of sessions) {
    const existing = target.get(session.sessionId)
    if (!existing) {
      target.set(session.sessionId, cloneClaudeSession(session))
      continue
    }

    if (session.locationModelBreakdown) {
      for (const row of session.locationModelBreakdown) {
        addModelUsage(existing, row.model, row)
      }
    } else if (existing.locationModelBreakdown || existing.model !== session.model) {
      for (const location of session.locationBreakdown) {
        addModelUsage(existing, session.model, location)
      }
    }
    mergeSessionMetadata(existing, session)
    existing.turnCount += session.turnCount
    existing.totalInputTokens += session.totalInputTokens
    existing.totalOutputTokens += session.totalOutputTokens
    existing.totalCacheReadTokens += session.totalCacheReadTokens
    existing.totalCacheWriteTokens += session.totalCacheWriteTokens
    existing.totalCacheWrite1hTokens += session.totalCacheWrite1hTokens

    for (const location of session.locationBreakdown) {
      const existingLocation =
        existing.locationBreakdown.find((entry) => entry.locationKey === location.locationKey) ??
        null
      if (existingLocation) {
        existingLocation.turnCount += location.turnCount
        existingLocation.inputTokens += location.inputTokens
        existingLocation.outputTokens += location.outputTokens
        existingLocation.cacheReadTokens += location.cacheReadTokens
        existingLocation.cacheWriteTokens += location.cacheWriteTokens
        existingLocation.cacheWrite1hTokens += location.cacheWrite1hTokens
        addLongContext(existingLocation, location.longContext)
      } else {
        existing.locationBreakdown.push(cloneClaudeTokens(location))
      }
    }
  }
}

export function mergeClaudeDailyAggregates(
  target: Map<string, ClaudeUsageDailyAggregate>,
  dailyAggregates: ClaudeUsageDailyAggregate[]
): void {
  for (const aggregate of dailyAggregates) {
    const key = `${aggregate.day}::${aggregate.model ?? 'unknown'}::${aggregate.projectKey}`
    const existing = target.get(key)
    if (!existing) {
      target.set(
        key,
        aggregate.longContext
          ? { ...aggregate, longContext: { ...aggregate.longContext } }
          : { ...aggregate }
      )
      continue
    }
    existing.turnCount += aggregate.turnCount
    existing.zeroCacheReadTurnCount += aggregate.zeroCacheReadTurnCount
    existing.inputTokens += aggregate.inputTokens
    existing.outputTokens += aggregate.outputTokens
    existing.cacheReadTokens += aggregate.cacheReadTokens
    existing.cacheWriteTokens += aggregate.cacheWriteTokens
    existing.cacheWrite1hTokens += aggregate.cacheWrite1hTokens
    addLongContext(existing, aggregate.longContext)
  }
}

export function finalizeClaudeSessions(
  sessionsById: Map<string, ClaudeUsageSession>
): ClaudeUsageSession[] {
  for (const session of sessionsById.values()) {
    session.locationBreakdown.sort((left, right) => {
      const leftTotal = left.inputTokens + left.outputTokens
      const rightTotal = right.inputTokens + right.outputTokens
      return rightTotal - leftTotal
    })
    session.locationModelBreakdown?.sort(
      (left, right) =>
        (left.model ?? '').localeCompare(right.model ?? '') ||
        (left.worktreeId ?? '').localeCompare(right.worktreeId ?? '')
    )
    const primaryLocation = session.locationBreakdown[0] ?? null
    if (primaryLocation) {
      session.primaryRepoId = primaryLocation.repoId
      session.primaryWorktreeId = primaryLocation.worktreeId
    }
  }

  return [...sessionsById.values()].sort((left, right) =>
    right.lastTimestamp.localeCompare(left.lastTimestamp)
  )
}

export function aggregateClaudeUsage(turns: ClaudeUsageAttributedTurn[]): {
  sessions: ClaudeUsageSession[]
  dailyAggregates: ClaudeUsageDailyAggregate[]
} {
  const sessionsById = new Map<string, ClaudeUsageSession>()
  const dailyByKey = new Map<string, ClaudeUsageDailyAggregate>()

  for (const turn of turns) {
    const existingSession = sessionsById.get(turn.sessionId)
    if (!existingSession) {
      sessionsById.set(turn.sessionId, {
        sessionId: turn.sessionId,
        firstTimestamp: turn.timestamp,
        lastTimestamp: turn.timestamp,
        model: turn.model,
        lastCwd: turn.cwd,
        lastGitBranch: turn.gitBranch,
        primaryWorktreeId: turn.worktreeId,
        primaryRepoId: turn.repoId,
        turnCount: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalCacheReadTokens: 0,
        totalCacheWriteTokens: 0,
        totalCacheWrite1hTokens: 0,
        locationBreakdown: []
      })
    }

    const session = sessionsById.get(turn.sessionId)!
    const longContext = longContextTurnTokens(turn.model, turn)
    if (session.locationModelBreakdown || session.model !== turn.model) {
      addModelUsage(session, turn.model, { ...turn, longContext })
    }
    mergeSessionMetadata(session, turn)
    session.turnCount++
    session.totalInputTokens += turn.inputTokens
    session.totalOutputTokens += turn.outputTokens
    session.totalCacheReadTokens += turn.cacheReadTokens
    session.totalCacheWriteTokens += turn.cacheWriteTokens
    session.totalCacheWrite1hTokens += turn.cacheWrite1hTokens

    const location =
      session.locationBreakdown.find((entry) => entry.locationKey === turn.projectKey) ?? null
    if (location) {
      location.turnCount++
      location.inputTokens += turn.inputTokens
      location.outputTokens += turn.outputTokens
      location.cacheReadTokens += turn.cacheReadTokens
      location.cacheWriteTokens += turn.cacheWriteTokens
      location.cacheWrite1hTokens += turn.cacheWrite1hTokens
      addLongContext(location, longContext)
    } else {
      session.locationBreakdown.push({
        locationKey: turn.projectKey,
        projectLabel: turn.projectLabel,
        repoId: turn.repoId,
        worktreeId: turn.worktreeId,
        turnCount: 1,
        inputTokens: turn.inputTokens,
        outputTokens: turn.outputTokens,
        cacheReadTokens: turn.cacheReadTokens,
        cacheWriteTokens: turn.cacheWriteTokens,
        cacheWrite1hTokens: turn.cacheWrite1hTokens,
        ...(longContext && { longContext })
      })
    }

    const dailyKey = `${turn.day}::${turn.model ?? 'unknown'}::${turn.projectKey}`
    const existingDaily = dailyByKey.get(dailyKey)
    if (existingDaily) {
      existingDaily.turnCount++
      if (turn.cacheReadTokens === 0) {
        existingDaily.zeroCacheReadTurnCount++
      }
      existingDaily.inputTokens += turn.inputTokens
      existingDaily.outputTokens += turn.outputTokens
      existingDaily.cacheReadTokens += turn.cacheReadTokens
      existingDaily.cacheWriteTokens += turn.cacheWriteTokens
      existingDaily.cacheWrite1hTokens += turn.cacheWrite1hTokens
      addLongContext(existingDaily, longContext)
    } else {
      dailyByKey.set(dailyKey, {
        day: turn.day,
        model: turn.model,
        projectKey: turn.projectKey,
        projectLabel: turn.projectLabel,
        repoId: turn.repoId,
        worktreeId: turn.worktreeId,
        turnCount: 1,
        zeroCacheReadTurnCount: turn.cacheReadTokens === 0 ? 1 : 0,
        inputTokens: turn.inputTokens,
        outputTokens: turn.outputTokens,
        cacheReadTokens: turn.cacheReadTokens,
        cacheWriteTokens: turn.cacheWriteTokens,
        cacheWrite1hTokens: turn.cacheWrite1hTokens,
        ...(longContext && { longContext })
      })
    }
  }

  return {
    sessions: finalizeClaudeSessions(sessionsById),
    dailyAggregates: [...dailyByKey.values()].sort((left, right) =>
      left.day === right.day
        ? left.projectLabel.localeCompare(right.projectLabel)
        : left.day.localeCompare(right.day)
    )
  }
}

export function getSessionProjectLabel(locationBreakdown: ClaudeUsageLocationBreakdown[]): string {
  if (locationBreakdown.length === 0) {
    return 'Unknown location'
  }
  if (locationBreakdown.length === 1) {
    return locationBreakdown[0].projectLabel
  }
  return 'Multiple locations'
}
