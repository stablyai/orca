import type { AutomationRun } from '../../../../shared/automations/history/automation-run'

export type ScheduledAutomationRunSummary = Pick<
  AutomationRun,
  'automationId' | 'trigger' | 'chatSessionId' | 'createdAt' | 'notStarted'
>

/** Scheduled automation chat sessions already replaced by a newer started scheduled run of the same automation. */
export function collectSupersededScheduledAutomationSessionIds(
  runs: readonly ScheduledAutomationRunSummary[]
): Set<string> {
  const latestStartedByAutomation = new Map<
    string,
    { createdAt: number; sessionId: string | null }
  >()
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
    if (run.notStarted) {
      continue
    }
    const current = latestStartedByAutomation.get(run.automationId)
    if (!current || run.createdAt > current.createdAt) {
      latestStartedByAutomation.set(run.automationId, { createdAt: run.createdAt, sessionId })
    }
  }

  for (const latest of latestStartedByAutomation.values()) {
    if (latest.sessionId) {
      protectedSessions.add(latest.sessionId)
    }
  }

  const superseded = new Set<string>()
  for (const entry of scheduledRunSessions) {
    if (protectedSessions.has(entry.sessionId)) {
      continue
    }
    const latest = latestStartedByAutomation.get(entry.automationId)
    if (latest && latest.createdAt > entry.createdAt) {
      superseded.add(entry.sessionId)
    }
  }
  return superseded
}
