import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { isTaskMovingFrom } from '../../db/session-archive/session-archive-records'
import {
  unlinkedOnPairedComputer,
  withQuestionLink
} from '../../../rpc/methods/orchestration/worker/start/worker-question-link'

type RetriedAttempt = Pick<DispatchContextRow, 'id' | 'for_message_id'>

/** The attempt a retry --on names that the server never saw, so the retry starts afresh there: one
 *  that ran here, or one a move or resume is carrying off another server. */
export function attemptHereRetriedOnServer(
  db: OrchestrationDb,
  retryOf: string | undefined
): RetriedAttempt | undefined {
  if (retryOf && isTaskMovingFrom(db, retryOf)) {
    return { id: retryOf, for_message_id: null }
  }
  const prior = retryOf ? db.dispatches.getDispatchContextById(retryOf) : undefined
  if (prior?.origin_ref) {
    throw new OrchestrationError(
      'invalid_argument',
      `Dispatch ${prior.id} works on a bot item, so its retry can't use --on: an item's workers start on this computer, where the item is. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return prior
}

/** The question the attempt here was for stays here: a worker on a server can't be linked to it. */
export function withQuestionLeftHere<T>(
  prior: RetriedAttempt | undefined,
  forQuestion: string | undefined,
  placed: T
): T {
  const question = forQuestion === undefined ? prior?.for_message_id : null
  return withQuestionLink(question ? unlinkedOnPairedComputer(question) : undefined, placed)
}
