import type { ReadOnlySessionMode } from '../../../../../bots/bot-look-around-policy'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'

// Sessions launched with `--readonly`: registered before create so the initial attach sees `'worker-readonly'`.
const readOnlyWorkerSessions = new Set<string>()

export function registerReadOnlyWorkerSession(sessionId: string, enabled?: boolean): void {
  if (enabled) {
    readOnlyWorkerSessions.add(sessionId)
  }
}

export function forgetReadOnlyWorkerSession(sessionId: string): void {
  readOnlyWorkerSessions.delete(sessionId)
}

/** Whether a structured session runs under `--readonly` worker enforcement. */
export function resolveWorkerReadOnlySessionMode(
  sessionId: string,
  db?: OrchestrationDb | null
): ReadOnlySessionMode | null {
  if (db) {
    const dbState = db.getWorkerSessionReadOnlyDbState(sessionId)
    if (dbState === 'active-enforced') {
      return 'worker-readonly'
    }
    if (dbState === 'none') {
      readOnlyWorkerSessions.delete(sessionId)
      return null
    }
  }
  return readOnlyWorkerSessions.has(sessionId) ? 'worker-readonly' : null
}
