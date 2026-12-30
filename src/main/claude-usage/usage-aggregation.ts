import type {
  ClaudeUsageAttributedTurn,
  ClaudeUsageDailyAggregate,
  ClaudeUsageLocationBreakdown,
  ClaudeUsageModelTokens,
  ClaudeUsageSession
} from './types'
import { addLongContext, totalClaudeTokens } from './claude-billable-tokens'
import { longContextTurnTokens, resolveClaudeSessionModel } from './claude-model-pricing'
import { usageDailyAggregateKey } from '../usage/rollups/usage-rollup-records'

function cloneClaudeLocationBreakdown(
  location: ClaudeUsageLocationBreakdown
): ClaudeUsageLocationBreakdown {
  return {
    ...location,
    ...(location.longContext && { longContext: { ...location.longContext } }),
    ...(location.byModel && { byModel: location.byModel.map((row) => ({ ...row })) })
  }
}

function addModelTokens(rows: ClaudeUsageModelTokens[], added: ClaudeUsageModelTokens): void {
  const row = rows.find((entry) => entry.model === added.model)
  if (!row) {
    rows.push({ ...added })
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
    ...session,
    locationBreakdown: session.locationBreakdown.map(cloneClaudeLocationBreakdown)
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
          delete existingLocation.byModel
        }
      } else {
        existing.locationBreakdown.push(cloneClaudeLocationBreakdown(location))
      }
    }
  }
}

export function mergeClaudeDailyAggregates(
  target: Map<string, ClaudeUsageDailyAggregate>,
  dailyAggregates: ClaudeUsageDailyAggregate[],
  includeSessionId = true
): void {
  for (const aggregate of dailyAggregates) {
    const key = usageDailyAggregateKey(aggregate, includeSessionId)
    const existing = target.get(key)
    if (!existing) {
      target.set(
        key,
        aggregate.longContext
          ? {
              ...aggregate,
              sessionId: includeSessionId ? aggregate.sessionId : undefined,
              longContext: { ...aggregate.longContext }
            }
          : { ...aggregate, sessionId: includeSessionId ? aggregate.sessionId : undefined }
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
      ...(longContext && { longContext })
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
        ...(longContext && { longContext }),
        byModel: [modelTokens]
      })
    }

    const dailyKey = usageDailyAggregateKey(turn)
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
        sessionId: turn.sessionId,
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
