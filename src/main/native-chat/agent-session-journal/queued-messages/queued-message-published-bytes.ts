import {
  audioDisplayBlocks,
  MAX_AUDIO_DATA_URL_BYTES
} from '../../../../shared/native-chat/media/native-chat-audio'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  type AgentSessionWireRefusal,
  refuse
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../../shared/remote-runtime/remote-runtime-memory-limits'
import '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { MAX_PROMPT_BYTES } from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { AGENT_SESSION_HISTORY_MAX_PAGE_BYTES } from '../../agent-session-wire/publication/history/agent-session-history-page-bounds'

/** Reserve history-page room within the outbound frame cap; oversized frames close remote sessions. */
export const QUEUED_MESSAGES_PUBLISHED_MAX_BYTES =
  (REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES - AGENT_SESSION_HISTORY_MAX_PAGE_BYTES) / 2

/** Keep room for the largest personal message despite agent-origin cards. */
export const QUEUED_MESSAGES_PERSON_RESERVE_BYTES = MAX_PROMPT_BYTES + 1024

export function queuedMessagePublishedBytesRefusal(
  bytes: number,
  fromPerson: boolean
): AgentSessionWireRefusal | null {
  const limit = fromPerson
    ? QUEUED_MESSAGES_PUBLISHED_MAX_BYTES
    : QUEUED_MESSAGES_PUBLISHED_MAX_BYTES - QUEUED_MESSAGES_PERSON_RESERVE_BYTES
  return bytes > limit
    ? refuse(
        'agent_session_operation_invalid',
        { reason: 'queueTooLarge' },
        "Too much text is waiting in this chat's queue. Delete a queued message or wait for one to go through."
      )
    : null
}

export function publishedQueuedBodyBytes(body: AgentJournalMessageItem): number {
  const blocks = audioDisplayBlocks(body.blocks)
  return Buffer.byteLength(
    JSON.stringify(blocks === body.blocks ? body : { ...body, blocks }),
    'utf8'
  )
}

export const QUEUED_BODIES_SQL = `SELECT json_extract(payload_json,'$.body') AS body
    FROM journal_queue_cards WHERE session_id=? AND epoch=? AND state IN ('waiting','returned')
    AND message_id NOT IN (SELECT value FROM json_each(?))`

/** The queue publishes placeholders, but the writer also bounds retained recordings across cards. */
export function queuedSendBytesRefusal(
  rows: readonly Record<string, unknown>[],
  body: AgentJournalMessageItem,
  fromPerson: boolean,
  operation: 'admit' | 'return' = 'admit'
): AgentSessionWireRefusal | null {
  let bytes = 0
  let audioBytes = 0
  function count(message: AgentJournalMessageItem) {
    bytes += publishedQueuedBodyBytes(message)
    for (const block of message.blocks) {
      if (block.type === 'audio') {
        audioBytes += block.dataUrl.length
      }
    }
  }
  count(body)
  for (const row of rows) {
    count(JSON.parse(String(row.body)))
  }
  return queuedMessagePublishedBytesRefusal(
    // Returning an admitted recording transfers its reservation to the card.
    // Even an over-budget legacy queue must keep it, subject to the wire limit.
    operation === 'admit' && audioBytes > MAX_AUDIO_DATA_URL_BYTES ? Infinity : bytes,
    fromPerson
  )
}

// Reserve capacity for recordings that may need a returned card until dispatch settles.
export const PENDING_AUDIO_SQL = `SELECT admission_body_json AS body
      FROM journal_submission_attempts INDEXED BY journal_submission_recovery
      WHERE session_id=? AND epoch=? AND current=1
        AND (dispatch_state='pending' OR (dispatch_state='unknown' AND recovered=0))
        AND EXISTS (SELECT 1 FROM json_each(admission_body_json, '$.blocks')
          WHERE json_extract(value, '$.type')='audio')`
