import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'

/** Refuse `--work-id` for an unknown work before any worker starts. */
export function assertPersistantWorkExists(db: OrchestrationDb, workId: string | undefined): void {
  if (workId && !db.getPersistantWork(workId)) {
    throw new OrchestrationError('invalid_argument', `Unknown Persistant work: ${workId}`, {
      effectsApplied: false
    })
  }
}

/** Record the started worker under its work, and the starting chat as one of the work's chats. */
export function bindPersistantWorkDispatch(
  db: OrchestrationDb,
  workId: string | undefined,
  started: unknown,
  caller: OrchestrationEntryCaller | undefined
): void {
  if (!workId) {
    return
  }
  const dispatchId =
    started &&
    typeof started === 'object' &&
    'dispatchId' in started &&
    typeof started.dispatchId === 'string'
      ? started.dispatchId
      : null
  if (!dispatchId) {
    throw new OrchestrationError(
      'invalid_argument',
      'The worker started, but its dispatch could not be linked to the work. Check the worker before retrying.',
      { effectsApplied: true }
    )
  }
  db.linkPersistantWorkDispatch(workId, dispatchId)
  const sessionId = sessionCallerOf(caller)?.sessionId
  if (sessionId) {
    db.bindPersistantWorkSession(workId, sessionId)
  }
}
