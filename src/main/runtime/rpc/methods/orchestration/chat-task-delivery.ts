import { conversationRecordReader } from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
/** Queue the chat assignee's task as a composer card while busy; derive operation id from Dispatch so repeat sends replay instead of duplicating cards. */

import { createHash } from 'node:crypto'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { observeChatAssignee } from '../../../orchestration/workers/lifecycle/chat-assignee'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { exposeUtcTimestamp } from '../../../orchestration/db/utc-timestamp'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { sendAgentTurn } from '../../../orchestration/turn-delivery/send-agent-turn'
import { structuredPointerCallerKey } from '../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import type { DispatchContextRow } from '../../../orchestration/db/orchestration-records'
import { WORKER_SETTLED_STATES } from '../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { preambleDispatchState } from './structured-workers/orchestration-structured-worker-session'

/** Handed over in every case: started, still starting its agent, or held as a card. */
export type ChatTaskDelivery = 'accepted' | 'pending' | 'queued'

type ChatTaskDispatch = Pick<DispatchContextRow, 'id' | 'assignee_orca_session_id' | 'created_at'>

/** The host's `<13-digit ms>-<32 hex>` shape, stamped at the Dispatch's creation. */
export function chatTaskOperationId(
  dispatch: Pick<DispatchContextRow, 'id' | 'created_at'>
): string {
  const createdAt = Date.parse(exposeUtcTimestamp(dispatch.created_at) ?? dispatch.created_at)
  if (!Number.isSafeInteger(createdAt) || createdAt < 0) {
    throw new Error(`Dispatch ${dispatch.id} has an unreadable creation time.`)
  }
  const digest = createHash('sha256').update(dispatch.id).digest('hex').slice(0, 32)
  return `${String(createdAt).padStart(13, '0')}-${digest}`
}

/** Sends the task into the chat's live session. Throws when nothing was handed over. */
export async function sendChatTask(args: {
  db: OrchestrationDb
  dispatch: ChatTaskDispatch
  /** Who the task is from (`dispatchTaskSource`), shown on the chat's card or turn. */
  from: AgentMessageSource
  /** The text, or how to choose it once the chat's live session, this send's operation and the
   *  runtime fence it carries are known. */
  preamble: string | ((sessionId: string, operationId: string, fence: number) => Promise<string>)
}): Promise<ChatTaskDelivery> {
  const sessionId = args.dispatch.assignee_orca_session_id
  const host = getStructuredAgentSessionHost()
  const observed =
    sessionId && host
      ? observeChatAssignee(sessionId, args.db, conversationRecordReader(host.deps.store))
      : null
  if (!host || observed?.status !== 'live') {
    throw new OrchestrationError(
      'dispatch_preamble_undelivered',
      `The task was not delivered: ${observed && observed.status !== 'live' ? observed.reason : 'the chat cannot be reached here.'}`
    )
  }
  const operationId = chatTaskOperationId(args.dispatch)
  const text =
    typeof args.preamble === 'string'
      ? args.preamble
      : await args.preamble(observed.session.sessionId, operationId, observed.session.currentFence)
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }],
    from: args.from
  }
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host,
    sessionId: observed.session.sessionId,
    callerKey: structuredPointerCallerKey(args.dispatch.id),
    turn: {
      body,
      // As a person's message is: a busy chat queues it as a card, sent when the queue reaches it.
      delivery: 'queue',
      operationId,
      expectedRuntimeFence: observed.session.currentFence,
      // Re-check inside the admission write so an abandon or worker stop during `await args.preamble(...)` refuses the send.
      admitting: () => {
        const current = args.db.getDispatchContextById(args.dispatch.id)
        const worker = args.db.getWorkerDispatch(args.dispatch.id)
        if (
          !current ||
          !['pending', 'dispatched'].includes(current.status) ||
          (worker &&
            (WORKER_SETTLED_STATES.includes(worker.state) ||
              worker.state === 'stopping' ||
              worker.state === 'stop_unknown'))
        ) {
          throw new OrchestrationError(
            'dispatch_preamble_undelivered',
            `The task was not delivered: Dispatch ${args.dispatch.id} is no longer open.`
          )
        }
      }
    }
  })
  switch (outcome.kind) {
    case 'refused':
      throw new OrchestrationError(
        'dispatch_preamble_undelivered',
        `The task was refused: ${outcome.refusal.message}`
      )
    case 'queued':
      return 'queued'
    case 'sent':
      return preambleDispatchState(outcome.submission)
  }
}
