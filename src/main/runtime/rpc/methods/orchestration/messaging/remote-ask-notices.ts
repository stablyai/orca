/** A question a worker on a paired computer asked this Orca's coordinator, under a Run whose
 *  workers that computer runs: the notice goes there the way the answer would, as coordinator mail
 *  to the worker's Dispatch, and its outcome is recorded once the computer has taken it. */

import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { QuestionNoticeWriter } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { getRemoteOwnedQuestion } from '../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { getOpenRemoteRunLink } from '../../../../orchestration/db/remote-owned/remote-run-links'
import {
  callRemoteOwnedServer,
  type RemoteOwnedRuntime
} from '../../../../orchestration/federation/remote-owned/remote-owned-calls'
import { isRemoteServerUnreachable } from '../../../../orchestration/federation/remote-owned/remote-server-unreachable'
import { workerAskNoticeText } from './worker-ask-notices'
import { noteQuestionEdge } from '../../../../orchestration/db/messages/question-edges'

const SEND_TIMEOUT_MS = 30_000

export function questionNoticeRequestId(messageId: string): string {
  return `question-notice:${messageId}`
}

/** Notices on their way to a paired computer; a decision while one is out doesn't send it again. */
const sending = new Set<string>()
/** Paired computers a notice couldn't reach: their next successful pull sends it again. */
const unreachable = new Set<string>()

/** A message forwarded to a paired worker holds its pending ask only when threaded to it for its Dispatch. */
export function forwardedRemoteAskHold(
  values: Record<string, unknown>,
  question: { message_id: string; dispatch_id: string },
  answer?: unknown
): { messageId: string; heldBy: string } | undefined {
  const lifecycle =
    answer && typeof answer === 'object' && 'lifecycle' in answer ? answer.lifecycle : undefined
  if (
    lifecycle &&
    typeof lifecycle === 'object' &&
    'action' in lifecycle &&
    lifecycle.action === 'rejected'
  ) {
    return undefined
  }
  const messageId = typeof values.threadId === 'string' ? values.threadId : undefined
  const from = typeof values.from === 'string' && values.from.length > 0 ? values.from : undefined
  const to = typeof values.to === 'string' ? values.to : undefined
  const type = typeof values.type === 'string' ? values.type : 'status'
  if (
    !messageId ||
    !from ||
    messageId !== question.message_id ||
    to !== `dispatch:${question.dispatch_id}` ||
    type === 'question'
  ) {
    return undefined
  }
  return { messageId, heldBy: from }
}

/** A paired computer answered a pull: notices it couldn't take before are decided again. */
export function retryRemoteAskNotices(environmentId: string): void {
  if (unreachable.delete(environmentId)) {
    noteQuestionEdge({ kind: 'reachable', environmentId })
  }
}

function endRemoteAsk(db: OrchestrationDb, messageId: string, ended: 'unanswered' | 'dropped') {
  db.db
    .prepare(
      `UPDATE remote_owned_questions SET ended = ?, awaiting = NULL
       WHERE message_id = ? AND awaiting = 1 AND ended IS NULL`
    )
    .run(ended, messageId)
}

export function remoteAskNotices(runtime: RemoteOwnedRuntime, taker: string): QuestionNoticeWriter {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const dropped = taker.startsWith('dropped:') ? taker.slice('dropped:'.length) : null
  return ({ messageId }) => {
    const question = getRemoteOwnedQuestion(db, messageId)
    if (!question) {
      return 'told'
    }
    const link = getOpenRemoteRunLink(db, question.conversation_id)
    if (!link) {
      // The computer no longer runs this Run's workers: no notice can reach the worker.
      endRemoteAsk(db, messageId, 'dropped')
      return 'told'
    }
    if (question.held_by_current === 1) {
      return 'held'
    }
    if (sending.has(messageId)) {
      return 'sending'
    }
    sending.add(messageId)
    // A reset while it was out leaves nothing here to record.
    const ended = (outcome: 'unanswered' | 'dropped') => {
      if (runtime.parts.orchestration.getOrchestrationDb() === db) {
        endRemoteAsk(db, messageId, outcome)
      }
    }
    // After the decision's write commits; the stable request id makes a resend after a lost
    // receipt return the computer's first one instead of sending the notice twice.
    queueMicrotask(() => {
      void callRemoteOwnedServer(runtime, link, {
        method: 'orchestration.send',
        params: {
          to: `dispatch:${question.dispatch_id}`,
          subject: 'Re: Question',
          body: workerAskNoticeText(question.run_id, dropped ?? 'unanswered'),
          type: 'status',
          threadId: messageId
        },
        timeoutMs: SEND_TIMEOUT_MS,
        requestId: questionNoticeRequestId(messageId),
        whileLink: ['open']
      })
        .then((receipt) => {
          const expired =
            typeof receipt === 'object' &&
            receipt !== null &&
            'expired' in receipt &&
            receipt.expired === true
          ended(expired || dropped !== null ? 'dropped' : 'unanswered')
        })
        .catch((error: unknown) => {
          if (isRemoteServerUnreachable(error)) {
            unreachable.add(question.environment_id)
            return
          }
          // The computer refused it: telling again would only be refused again.
          console.warn(
            `[agent-questions] a paired computer refused question ${messageId}'s notice`,
            error
          )
          ended(dropped === null ? 'unanswered' : 'dropped')
        })
        .finally(() => sending.delete(messageId))
    })
    return 'sending'
  }
}
