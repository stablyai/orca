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

/** Resolve Work ownership for a start, including retries issued without a chat session. */
export function resolvePersistantWorkId(
  db: OrchestrationDb,
  explicitWorkId: string | undefined,
  retryOf: string | undefined,
  sessionId: string | undefined
): string | undefined {
  if (explicitWorkId) {
    return explicitWorkId
  }
  if (retryOf) {
    const retryWork = db.getPersistantWorkForDispatch(retryOf)
    if (retryWork) {
      return retryWork.id
    }
  }
  return sessionId ? db.getPersistantWorkForSession(sessionId)?.id : undefined
}

const NO_PUBLICATION =
  /(?:\b(?:do not|don't|without|no)\s+(?:publish|release|deploy|push)\b|\u4e0d(?:\u8981|\u5f97|\u53ef).{0,8}(?:\u53d1\u5e03|\u4e0a\u7ebf|\u63a8\u9001)|\u7981\u6b62.{0,8}(?:\u53d1\u5e03|\u4e0a\u7ebf|\u63a8\u9001|push))/i
const PUBLICATION_ACTION =
  /\b(?:git\s+push|npm\s+publish|pnpm\s+publish|yarn\s+publish|docker\s+push|gh\s+release|vercel\s+deploy|fly\s+deploy|kubectl\s+apply)\b|(?:\u6267\u884c|\u8fdb\u884c|\u5b8c\u6210).{0,8}(?:\u53d1\u5e03|\u4e0a\u7ebf|\u63a8\u9001)/i

/** Refuse the small set of irreversible publication actions when a Work explicitly forbids them. */
export function assertPersistantWorkAuthority(
  db: OrchestrationDb,
  workId: string | undefined,
  requestedText: string,
  requestedBy?: string | null
): void {
  if (!workId) {
    return
  }
  const work = db.getPersistantWork(workId)
  if (!work || !NO_PUBLICATION.test(work.authority) || !PUBLICATION_ACTION.test(requestedText)) {
    return
  }
  const action = requestedText.match(PUBLICATION_ACTION)?.[0] ?? 'publication action'
  const reason = `Work authority forbids publication or deployment: ${work.authority}`
  db.recordPersistantAuthorityEvent({ workId, action, reason, requestedBy })
  throw new OrchestrationError('authority_denied', `${reason}. No worker started.`, {
    effectsApplied: false,
    workId,
    action
  })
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
