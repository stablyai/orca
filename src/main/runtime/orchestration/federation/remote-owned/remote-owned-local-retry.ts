import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import {
  unlinkedOnPairedComputer,
  withQuestionLink
} from '../../../rpc/methods/orchestration/worker/start/worker-question-link'

/** The attempt here a retry --on names; the server never saw it, so the retry starts afresh there. */
export function attemptHereRetriedOnServer(
  db: OrchestrationDb,
  retryOf: string | undefined
): DispatchContextRow | undefined {
  return retryOf ? db.dispatches.getDispatchContextById(retryOf) : undefined
}

/** The question the attempt here was for stays here: a worker on a server can't be linked to it. */
export function withQuestionLeftHere<T>(
  prior: DispatchContextRow | undefined,
  forQuestion: string | undefined,
  placed: T
): T {
  const question = forQuestion === undefined ? prior?.for_message_id : null
  return withQuestionLink(question ? unlinkedOnPairedComputer(question) : undefined, placed)
}
