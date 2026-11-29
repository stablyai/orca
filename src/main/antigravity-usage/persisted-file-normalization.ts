import type { AntigravityUsagePersistedFile } from './types'

/** Backfill older or partial cache entries so scans never silently reuse incomplete projections. */
export function normalizeAntigravityUsagePersistedFiles(
  files: AntigravityUsagePersistedFile[] | undefined
): AntigravityUsagePersistedFile[] {
  return (files ?? []).map((file) => ({
    ...file,
    ...(Array.isArray(file.sessions) && Array.isArray(file.dailyAggregates)
      ? {}
      : { sessions: [], dailyAggregates: [], mtimeMs: -1, size: -1 }),
    kind: file.kind === 'transcript' ? 'transcript' : 'db',
    conversationId: file.conversationId ?? '',
    walMtimeMs: file.walMtimeMs ?? null,
    walSize: file.walSize ?? null,
    resolvedCwd: file.resolvedCwd ?? null,
    rootSessionId: file.rootSessionId ?? file.conversationId ?? '',
    learnedModels: Array.isArray(file.learnedModels) ? file.learnedModels : []
  }))
}
