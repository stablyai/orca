import type { AutomationRun } from '../../../../shared/automations/history/automation-run'

export type ScheduledAutomationRunSummary = Pick<
  AutomationRun,
  'automationId' | 'trigger' | 'chatSessionId' | 'createdAt' | 'status' | 'notStarted'
>

/** Scheduled automation chat sessions already replaced by a newer completed scheduled run of the same automation. */
export function scheduledReplacementTimes(
  runs: readonly ScheduledAutomationRunSummary[]
): Map<string, number> {
  const latestCompletedByAutomation = new Map<string, number>()
  const protectedSessions = new Set<string>()
  const scheduledRunSessions: { automationId: string; sessionId: string; createdAt: number }[] = []

  for (const run of runs) {
    const sessionId = run.chatSessionId
    if (!sessionId) {
      continue
    }
    if (run.trigger !== 'scheduled') {
      protectedSessions.add(sessionId)
      continue
    }
    scheduledRunSessions.push({
      automationId: run.automationId,
      sessionId,
      createdAt: run.createdAt
    })
    // Admission precedes provider startup, so a dispatched run can still fail to start.
    if (run.status !== 'completed' || run.notStarted) {
      continue
    }
    const current = latestCompletedByAutomation.get(run.automationId)
    if (current === undefined || run.createdAt > current) {
      latestCompletedByAutomation.set(run.automationId, run.createdAt)
    }
  }

  const superseded = new Map<string, number>()
  for (const entry of scheduledRunSessions) {
    const latest = latestCompletedByAutomation.get(entry.automationId)
    if (latest !== undefined && latest > entry.createdAt) {
      superseded.set(entry.sessionId, Math.min(latest, superseded.get(entry.sessionId) ?? latest))
    } else {
      protectedSessions.add(entry.sessionId)
    }
  }
  // A later run can reuse a chat from before the last completed replacement.
  for (const id of protectedSessions) {
    superseded.delete(id)
  }
  return superseded
}

export type SupersededRunCheck = (
  sessionId: string,
  turnEndedAt: number | undefined,
  mode?: 'refresh'
) => boolean

/** A session check over the run history, cached between sweeps unless a switch is committing; false while runs are unreadable. */
export function createSupersededRunCheck(
  listRuns: () => readonly ScheduledAutomationRunSummary[] | undefined,
  ttlMs = 5_000,
  now: () => number = Date.now
): SupersededRunCheck {
  let cache: { expiresAt: number; sessions: Map<string, number> } | null = null
  return (sessionId, turnEndedAt, mode) => {
    const at = now()
    if (mode === 'refresh' || !cache || at >= cache.expiresAt) {
      const runs = listRuns()
      if (!runs) {
        cache = null
        return false
      }
      cache = {
        expiresAt: at + ttlMs,
        sessions: scheduledReplacementTimes(runs)
      }
    }
    const replacement = cache.sessions.get(sessionId)
    return replacement !== undefined && turnEndedAt !== undefined && turnEndedAt < replacement
  }
}
