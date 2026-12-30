import type {
  ClaudeUsageAttributedTurn,
  ClaudeUsageDailyAggregate,
  ClaudeUsageLocationBreakdown,
  ClaudeUsageModelTokens,
  ClaudeUsageSession
} from './types'
import { addLongContext, cloneTokenTotals, totalClaudeTokens } from './claude-billable-tokens'
import { longContextTurnTokens, resolveClaudeSessionModel } from './claude-model-pricing'

function cloneModelTokens(row: ClaudeUsageModelTokens): ClaudeUsageModelTokens {
  return {
    model: row.model,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cacheReadTokens: row.cacheReadTokens,
    cacheWriteTokens: row.cacheWriteTokens,
    cacheWrite1hTokens: row.cacheWrite1hTokens,
    longContext: row.longContext ? cloneTokenTotals(row.longContext) : undefined
  } satisfies Record<keyof ClaudeUsageModelTokens, unknown> & ClaudeUsageModelTokens
}

function cloneClaudeLocationBreakdown(
  location: ClaudeUsageLocationBreakdown
): ClaudeUsageLocationBreakdown {
  return {
    locationKey: location.locationKey,
    projectLabel: location.projectLabel,
    repoId: location.repoId,
    worktreeId: location.worktreeId,
    turnCount: location.turnCount,
    inputTokens: location.inputTokens,
    outputTokens: location.outputTokens,
    cacheReadTokens: location.cacheReadTokens,
    cacheWriteTokens: location.cacheWriteTokens,
    cacheWrite1hTokens: location.cacheWrite1hTokens,
    longContext: location.longContext ? cloneTokenTotals(location.longContext) : undefined,
    byModel: location.byModel ? location.byModel.map(cloneModelTokens) : undefined
  } satisfies Record<keyof ClaudeUsageLocationBreakdown, unknown> & ClaudeUsageLocationBreakdown
}

function addModelTokens(rows: ClaudeUsageModelTokens[], added: ClaudeUsageModelTokens): void {
  const row = rows.find((entry) => entry.model === added.model)
  if (!row) {
    rows.push(cloneModelTokens(added))
    return
  }
  row.inputTokens += added.inputTokens
  row.outputTokens += added.outputTokens
  row.cacheReadTokens += added.cacheReadTokens
  row.cacheWriteTokens += added.cacheWriteTokens
  row.cacheWrite1hTokens += added.cacheWrite1hTokens
  addLongContext(row, added.longContext)
}

function cloneClaudeSession(session: ClaudeUsageSession): ClaudeUsageSession {
  return {
    sessionId: session.sessionId,
    firstTimestamp: session.firstTimestamp,
    lastTimestamp: session.lastTimestamp,
    model: session.model,
    lastCwd: session.lastCwd,
    lastGitBranch: session.lastGitBranch,
    primaryWorktreeId: session.primaryWorktreeId,
    primaryRepoId: session.primaryRepoId,
    turnCount: session.turnCount,
    totalInputTokens: session.totalInputTokens,
    totalOutputTokens: session.totalOutputTokens,
    totalCacheReadTokens: session.totalCacheReadTokens,
    totalCacheWriteTokens: session.totalCacheWriteTokens,
    totalCacheWrite1hTokens: session.totalCacheWrite1hTokens,
    locationBreakdown: session.locationBreakdown.map(cloneClaudeLocationBreakdown)
  } satisfies Record<keyof ClaudeUsageSession, unknown> & ClaudeUsageSession
}

function cloneClaudeDailyAggregate(
  aggregate: ClaudeUsageDailyAggregate
): ClaudeUsageDailyAggregate {
  return {
    day: aggregate.day,
    model: aggregate.model,
    projectKey: aggregate.projectKey,
    projectLabel: aggregate.projectLabel,
    repoId: aggregate.repoId,
    worktreeId: aggregate.worktreeId,
    turnCount: aggregate.turnCount,
    zeroCacheReadTurnCount: aggregate.zeroCacheReadTurnCount,
    inputTokens: aggregate.inputTokens,
    outputTokens: aggregate.outputTokens,
    cacheReadTokens: aggregate.cacheReadTokens,
    cacheWriteTokens: aggregate.cacheWriteTokens,
    cacheWrite1hTokens: aggregate.cacheWrite1hTokens,
    longContext: aggregate.longContext ? cloneTokenTotals(aggregate.longContext) : undefined
  } satisfies Record<keyof ClaudeUsageDailyAggregate, unknown> & ClaudeUsageDailyAggregate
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

    if (session.firstTimestamp < existing.firstTimestamp) {
      existing.firstTimestamp = session.firstTimestamp
    }
    if (session.lastTimestamp > existing.lastTimestamp) {
      existing.lastTimestamp = session.lastTimestamp
      existing.lastCwd = session.lastCwd
      existing.lastGitBranch = session.lastGitBranch
    }
    existing.model = resolveClaudeSessionModel(existing.model, session.model)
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
        if (existingLocation.byModel && location.byModel) {
          for (const row of location.byModel) {
            addModelTokens(existingLocation.byModel, row)
          }
        } else {
          existingLocation.byModel = undefined
        }
      } else {
        existing.locationBreakdown.push(cloneClaudeLocationBreakdown(location))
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
      target.set(key, cloneClaudeDailyAggregate(aggregate))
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
    session.locationBreakdown.sort(
      (left, right) => totalClaudeTokens(right) - totalClaudeTokens(left)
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
    let session = sessionsById.get(turn.sessionId)
    if (!session) {
      session = {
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
      }
      sessionsById.set(turn.sessionId, session)
    }

    const longContext = longContextTurnTokens(turn.model, turn)
    if (turn.timestamp < session.firstTimestamp) {
      session.firstTimestamp = turn.timestamp
    }
    if (turn.timestamp > session.lastTimestamp) {
      session.lastTimestamp = turn.timestamp
      session.lastCwd = turn.cwd
      session.lastGitBranch = turn.gitBranch
    }
    session.model = resolveClaudeSessionModel(session.model, turn.model)
    session.turnCount++
    session.totalInputTokens += turn.inputTokens
    session.totalOutputTokens += turn.outputTokens
    session.totalCacheReadTokens += turn.cacheReadTokens
    session.totalCacheWriteTokens += turn.cacheWriteTokens
    session.totalCacheWrite1hTokens += turn.cacheWrite1hTokens

    const modelTokens: ClaudeUsageModelTokens = {
      model: turn.model,
      inputTokens: turn.inputTokens,
      outputTokens: turn.outputTokens,
      cacheReadTokens: turn.cacheReadTokens,
      cacheWriteTokens: turn.cacheWriteTokens,
      cacheWrite1hTokens: turn.cacheWrite1hTokens,
      longContext
    }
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
      addModelTokens((location.byModel ??= []), modelTokens)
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
        longContext,
        byModel: [modelTokens]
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
        longContext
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
