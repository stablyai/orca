import type {
  ClaudeUsageDailyAggregate,
  ClaudeUsageDeferredTokenMax,
  ClaudeUsagePersistedFile,
  ClaudeUsageSession,
  ClaudeUsageTokenTotals
} from './types'
import {
  finalizeClaudeSessions,
  mergeClaudeDailyAggregates,
  mergeClaudeSessions
} from './usage-aggregation'
import {
  applyTokenCorrection,
  createClaudeUsageTokenCheckpoint,
  restoreEncounterOrder
} from './transcript-token-checkpoint'
import { buildClaudeUsageProjectionIntegrity } from './transcript-projection-integrity'

export function isValidDeferredTokenMax(row: unknown): row is ClaudeUsageDeferredTokenMax {
  if (!Array.isArray(row) || row.length !== 6 || typeof row[0] !== 'string') {
    return false
  }
  for (let i = 1; i < 6; i++) {
    if (typeof row[i] !== 'number' || !Number.isFinite(row[i]) || row[i] < 0) {
      return false
    }
  }
  return true
}

export function serializeDeferredTokenMaxima(
  entries: ReadonlyMap<string, ClaudeUsageTokenTotals>
): ClaudeUsageDeferredTokenMax[] {
  return [...entries.entries()].map(([key, t]) => [
    key,
    t.inputTokens,
    t.outputTokens,
    t.cacheReadTokens,
    t.cacheWriteTokens,
    t.cacheWrite1hTokens
  ])
}

export function deserializeDeferredTokenMaxima(
  existingRows: readonly ClaudeUsageDeferredTokenMax[] | undefined
): Map<string, ClaudeUsageTokenTotals> {
  const combined = new Map<string, ClaudeUsageTokenTotals>()
  for (const row of existingRows ?? []) {
    if (isValidDeferredTokenMax(row)) {
      combined.set(row[0], {
        inputTokens: row[1],
        outputTokens: row[2],
        cacheReadTokens: row[3],
        cacheWriteTokens: row[4],
        cacheWrite1hTokens: row[5]
      })
    }
  }
  return combined
}

function mergeAppliedDeferredMaxima(
  existingRows: readonly ClaudeUsageDeferredTokenMax[] | undefined,
  updates: ReadonlyMap<string, ClaudeUsageTokenTotals>
): Map<string, ClaudeUsageTokenTotals> | null {
  const combined = deserializeDeferredTokenMaxima(existingRows)
  let increased = false
  for (const [key, t] of updates) {
    const prev = combined.get(key)
    if (!prev) {
      combined.set(key, { ...t })
      increased = true
      continue
    }
    if (
      t.inputTokens > prev.inputTokens ||
      t.outputTokens > prev.outputTokens ||
      t.cacheReadTokens > prev.cacheReadTokens ||
      t.cacheWriteTokens > prev.cacheWriteTokens ||
      t.cacheWrite1hTokens > prev.cacheWrite1hTokens
    ) {
      prev.inputTokens = Math.max(prev.inputTokens, t.inputTokens)
      prev.outputTokens = Math.max(prev.outputTokens, t.outputTokens)
      prev.cacheReadTokens = Math.max(prev.cacheReadTokens, t.cacheReadTokens)
      prev.cacheWriteTokens = Math.max(prev.cacheWriteTokens, t.cacheWriteTokens)
      prev.cacheWrite1hTokens = Math.max(prev.cacheWrite1hTokens, t.cacheWrite1hTokens)
      increased = true
    }
  }
  return increased ? combined : null
}

function mergeDeferredClaudeTokenRow(
  byOwner: Map<string, Map<string, ClaudeUsageTokenTotals>>,
  ownerPath: string,
  row: ClaudeUsageDeferredTokenMax
): void {
  let updates = byOwner.get(ownerPath)
  if (!updates) {
    updates = new Map()
    byOwner.set(ownerPath, updates)
  }
  const existing = updates.get(row[0])
  if (existing) {
    existing.inputTokens = Math.max(existing.inputTokens, row[1])
    existing.outputTokens = Math.max(existing.outputTokens, row[2])
    existing.cacheReadTokens = Math.max(existing.cacheReadTokens, row[3])
    existing.cacheWriteTokens = Math.max(existing.cacheWriteTokens, row[4])
    existing.cacheWrite1hTokens = Math.max(existing.cacheWrite1hTokens, row[5])
    return
  }
  updates.set(row[0], {
    inputTokens: row[1],
    outputTokens: row[2],
    cacheReadTokens: row[3],
    cacheWriteTokens: row[4],
    cacheWrite1hTokens: row[5]
  })
}

export function collectDeferredClaudeTokenMaxima(
  projections: ReadonlyMap<string, ClaudeUsagePersistedFile>,
  ownerByKey: ReadonlyMap<string, string>,
  dirtyPaths: ReadonlySet<string>,
  dirtyFullReadOwners: ReadonlySet<string>
): Map<string, Map<string, ClaudeUsageTokenTotals>> {
  const deferredByOwner = new Map<string, Map<string, ClaudeUsageTokenTotals>>()
  if (dirtyPaths.size === 0) {
    return deferredByOwner
  }
  for (const sourcePath of dirtyPaths) {
    for (const row of projections.get(sourcePath)?.deferredTokenMaxima ?? []) {
      const ownerPath = isValidDeferredTokenMax(row) ? ownerByKey.get(row[0]) : undefined
      if (ownerPath && ownerPath !== sourcePath) {
        mergeDeferredClaudeTokenRow(deferredByOwner, ownerPath, row)
      }
    }
  }
  if (dirtyFullReadOwners.size === 0) {
    return deferredByOwner
  }
  for (const [sourcePath, file] of projections) {
    if (dirtyPaths.has(sourcePath) || !file.deferredTokenMaxima?.length) {
      continue
    }
    for (const row of file.deferredTokenMaxima) {
      const ownerPath = isValidDeferredTokenMax(row) ? ownerByKey.get(row[0]) : undefined
      if (ownerPath && ownerPath !== sourcePath && dirtyFullReadOwners.has(ownerPath)) {
        mergeDeferredClaudeTokenRow(deferredByOwner, ownerPath, row)
      }
    }
  }
  return deferredByOwner
}

function hasStrictTokenIncrease(
  owner: ClaudeUsagePersistedFile,
  updates: ReadonlyMap<string, ClaudeUsageTokenTotals>
): boolean {
  const maxima = owner.parseResumeState?.ownedTokenMaxima
  if (!maxima || maxima.length !== owner.ownedDedupeKeys.length) {
    return false
  }
  for (let index = 0; index < owner.ownedDedupeKeys.length; index++) {
    const update = updates.get(owner.ownedDedupeKeys[index])
    if (!update) {
      continue
    }
    const row = maxima[index]
    if (
      update.inputTokens > row[0] ||
      update.outputTokens > row[1] ||
      update.cacheReadTokens > row[2] ||
      update.cacheWriteTokens > row[3] ||
      update.cacheWrite1hTokens > row[4]
    ) {
      return true
    }
  }
  return false
}

/** Propagates higher token maxima seen on deferred duplicate copies into the owning file's projection. */
export function applyDeferredClaudeTokenMaxima(
  owner: ClaudeUsagePersistedFile,
  updates: ReadonlyMap<string, ClaudeUsageTokenTotals>
): ClaudeUsagePersistedFile {
  if (!owner.parseResumeState || updates.size === 0 || !hasStrictTokenIncrease(owner, updates)) {
    return owner
  }
  const sessions = new Map<string, ClaudeUsageSession>()
  const daily = new Map<string, ClaudeUsageDailyAggregate>()
  mergeClaudeSessions(sessions, owner.sessions)
  const attributed =
    owner.modelBreakdownFor !== undefined &&
    owner.modelBreakdownFor === owner.parseResumeState.projectionIntegrity
  if (!attributed) {
    for (const session of sessions.values()) {
      delete session.locationModelBreakdown
    }
  }
  mergeClaudeDailyAggregates(daily, owner.dailyAggregates)
  const owned = createClaudeUsageTokenCheckpoint(owner)
  for (const [key, totals] of updates) {
    if (!owned.find(key)) {
      continue
    }
    const correction = owned.increase(key, totals)
    if (correction) {
      applyTokenCorrection(correction, sessions, daily)
    }
  }
  const order = new Map(
    owner.parseResumeState.encounterOrder.map((entry) => [entry.sessionId, [...entry.projectKeys]])
  )
  const updated: ClaudeUsagePersistedFile = {
    ...owner,
    sessions: finalizeClaudeSessions(restoreEncounterOrder(sessions, order)),
    dailyAggregates: [...daily.values()].sort((a, b) =>
      a.day === b.day ? a.projectLabel.localeCompare(b.projectLabel) : a.day.localeCompare(b.day)
    ),
    parseResumeState: {
      ...owner.parseResumeState,
      ...owned.finish()
    }
  }
  updated.parseResumeState!.projectionIntegrity = buildClaudeUsageProjectionIntegrity(updated)
  if (attributed) {
    updated.modelBreakdownFor = updated.parseResumeState!.projectionIntegrity
  }
  return updated
}

export async function reconcileDeferredClaudeTokenMaxima(params: {
  projections: Map<string, ClaudeUsagePersistedFile>
  ownerByKey: ReadonlyMap<string, string>
  dirtyPaths: ReadonlySet<string>
  dirtyFullReadOwners: ReadonlySet<string>
  reprojectSmallOwner: (
    ownerPath: string,
    ownerProjection: ClaudeUsagePersistedFile,
    updates: ReadonlyMap<string, ClaudeUsageTokenTotals>
  ) => Promise<'ok' | 'pending' | 'failed'>
}): Promise<void> {
  const { projections, ownerByKey, dirtyPaths, dirtyFullReadOwners, reprojectSmallOwner } = params
  if (dirtyPaths.size === 0) {
    return
  }
  const deferredByOwner = collectDeferredClaudeTokenMaxima(
    projections,
    ownerByKey,
    dirtyPaths,
    dirtyFullReadOwners
  )
  const keepPendingOwners = new Set<string>()
  for (const [ownerPath, updates] of deferredByOwner) {
    const ownerProjection = projections.get(ownerPath)
    if (!ownerProjection) {
      continue
    }
    if (ownerProjection.parseResumeState) {
      projections.set(ownerPath, applyDeferredClaudeTokenMaxima(ownerProjection, updates))
      continue
    }
    const combined = mergeAppliedDeferredMaxima(ownerProjection.appliedDeferredMaxima, updates)
    if (!combined) {
      continue
    }
    const status = await reprojectSmallOwner(ownerPath, ownerProjection, combined)
    if (status === 'failed') {
      keepPendingOwners.add(ownerPath)
      projections.set(ownerPath, { ...ownerProjection, deferredReconcilePending: true })
    } else if (status === 'pending') {
      keepPendingOwners.add(ownerPath)
    }
  }
  for (const path of dirtyPaths) {
    if (keepPendingOwners.has(path)) {
      continue
    }
    const file = projections.get(path)
    if (file?.deferredReconcilePending) {
      const { deferredReconcilePending: _cleared, ...clean } = file
      projections.set(path, clean)
    }
  }
}
