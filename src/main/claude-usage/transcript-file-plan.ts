import { getClaudeUsageProcessedFileStat } from './transcript-record-parser'
import { CLAUDE_USAGE_PROJECTION_VERSION } from './transcript-usage-projection'
import type { ClaudeUsageVerifiedSources } from './persisted-projection-validation'
import type {
  ClaudeUsageDailyAggregate,
  ClaudeUsagePersistedFile,
  ClaudeUsageParseResumeState,
  ClaudeUsageSession
} from './types'
import type { ClaudeUsageWorktreeLookup } from './worktree-attribution'
import {
  finalizeClaudeSessions,
  mergeClaudeDailyAggregates,
  mergeClaudeLocations
} from './usage-aggregation'
import { buildClaudeUsageProjectionIntegrity } from './transcript-projection-integrity'
import { restoreEncounterOrder } from './transcript-token-checkpoint'

/** V3 retained the literal cwd of unowned groups. Owned groups may have stronger evidence than an offline alias supplies today. */
async function migrateClaudeUsageAttribution(
  file: ClaudeUsagePersistedFile,
  lookup: ClaudeUsageWorktreeLookup
): Promise<ClaudeUsagePersistedFile> {
  const recovered = new Map<string, { projectLabel: string; repoId: string; worktreeId: string }>()
  const keys = new Set(file.dailyAggregates.map((row) => row.projectKey))
  for (const key of keys) {
    if (key.startsWith('cwd:')) {
      const owner = await lookup(key.slice(4))
      if (owner) {
        recovered.set(key, {
          projectLabel: owner.displayName,
          repoId: owner.repoId,
          worktreeId: owner.worktreeId
        })
      }
    }
  }
  const migrated = { ...file, projectionVersion: CLAUDE_USAGE_PROJECTION_VERSION }
  if (!recovered.size) {
    return migrated
  }
  const projectKey = (key: string) => {
    const owner = recovered.get(key)
    return owner ? `worktree:${owner.worktreeId}` : key
  }
  const sessions = new Map<string, ClaudeUsageSession>()
  for (const session of file.sessions) {
    const locations = session.locationBreakdown.map((location) => ({
      ...location,
      ...recovered.get(location.locationKey),
      locationKey: projectKey(location.locationKey)
    }))
    const next = { ...session, locationBreakdown: [] }
    mergeClaudeLocations(next.locationBreakdown, locations)
    sessions.set(session.sessionId, next)
  }
  const daily = new Map<string, ClaudeUsageDailyAggregate>()
  mergeClaudeDailyAggregates(
    daily,
    file.dailyAggregates.map((row) => ({
      ...row,
      ...recovered.get(row.projectKey),
      projectKey: projectKey(row.projectKey)
    }))
  )
  migrated.dailyAggregates = [...daily.values()]
  const checkpoint = file.parseResumeState
  if (checkpoint) {
    const order = new Map(
      checkpoint.encounterOrder.map(({ sessionId, projectKeys }) => [
        sessionId,
        [...new Set(projectKeys.map(projectKey))]
      ])
    )
    migrated.sessions = finalizeClaudeSessions(restoreEncounterOrder(sessions, order))
    migrated.parseResumeState = {
      ...checkpoint,
      encounterOrder: [...order].map(([sessionId, projectKeys]) => ({ sessionId, projectKeys })),
      projections: checkpoint.projections.map((row) => ({
        ...row,
        projectKey: projectKey(row.projectKey)
      }))
    }
    migrated.parseResumeState.projectionIntegrity = buildClaudeUsageProjectionIntegrity(migrated)
  } else {
    migrated.sessions = finalizeClaudeSessions(sessions)
  }
  return migrated
}

export type ClaudeUsageFilePlan = {
  previous: ClaudeUsagePersistedFile | undefined
  reusable: boolean
  resume: ClaudeUsageParseResumeState | null
  /** Bytes a changed file's read covers: its unread suffix when resumed. */
  readBytes: number
}

export async function planClaudeUsageFile(
  filePath: string,
  previous: ClaudeUsagePersistedFile | undefined,
  resumable: ReadonlySet<ClaudeUsagePersistedFile>,
  lookup: ClaudeUsageWorktreeLookup,
  verified: ClaudeUsageVerifiedSources | undefined,
  timeZone: string
): Promise<ClaudeUsageFilePlan> {
  const fileInfo = await getClaudeUsageProcessedFileStat(filePath)
  const previousId = previous?.physicalFileId ?? previous?.parseResumeState?.physicalFileId
  const unchanged =
    previous &&
    previous.physicalFileId !== undefined &&
    typeof previous.ctimeMs === 'number' &&
    previous.mtimeMs === fileInfo.mtimeMs &&
    previous.size === fileInfo.size &&
    previous.ctimeMs === fileInfo.ctimeMs &&
    (!previousId || !fileInfo.physicalFileId || previousId === fileInfo.physicalFileId)
  const canResume = previous && fileInfo.size > previous.size && resumable.has(previous)
  // v5 was written both with model splits and with alias attribution. Rebuild old splits on growth.
  const legacy = previous?.projectionVersion === 4 || previous?.projectionVersion === 5
  const projection =
    (previous?.projectionVersion === 3 || legacy) &&
    previous.projectionTimeZone === timeZone &&
    unchanged &&
    verified?.preserveV3Ownership &&
    verified.has(previous)
      ? await migrateClaudeUsageAttribution(previous, lookup)
      : previous
  const current =
    projection?.projectionVersion === CLAUDE_USAGE_PROJECTION_VERSION &&
    projection.projectionTimeZone === timeZone
  const reusable = Boolean(
    unchanged && (current || (legacy && previous.projectionTimeZone === timeZone))
  )
  // Migrating ownership cannot recover a missing model split from an older checkpoint.
  const resume =
    canResume &&
    current &&
    projection.sessions.every((session) =>
      session.locationBreakdown.every((location) => location.byModel !== undefined)
    )
      ? (projection.parseResumeState ?? null)
      : null
  return {
    previous: projection,
    reusable,
    resume,
    readBytes: reusable ? 0 : fileInfo.size - (resume?.parsedBytes ?? 0)
  }
}
