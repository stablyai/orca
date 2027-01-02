// A wake for the sender, not a reply on behalf of the other chat. The original thread stays open.
import { REPLY_DEADLINE_SENDER } from '#shared/orchestration/mailbox/background-wake-sender'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageRow } from '../../db/orchestration-records'
import type { PendingReplyDeadline } from '../../db/messages/reply-deadline'
import { generateId } from '../../db/generated-id'
import { structuredMailboxCustody } from '../routing/structured-session-mail-target'
import { readStructuredMailAdmitFacts } from '../structured-pointer/structured-mailbox-pointer-host'
import { chatMailHold } from '../delivery-hold/mailbox-delivery-hold'
import { botOwnerNoticeText } from '../../../../bots/core/bot-owner-notice-copy'

async function chatState(db: OrchestrationDb, handle: string) {
  const owner = structuredMailboxCustody(handle, db)
  if (typeof owner !== 'object') {
    return owner
  }
  const facts = await readStructuredMailAdmitFacts(owner.sessionId).catch(() => null)
  if (!facts) {
    return 'unverifiable'
  }
  const hold = chatMailHold(facts)
  if (!hold) {
    return facts.attached && facts.turnRunning ? 'active' : 'idle'
  }
  if (hold.kind === 'failed-turn') {
    return hold.usageLimit ? 'usage-limit' : 'failed-turn'
  }
  return hold.kind === 'behind-prompt' ? 'behind-prompt' : 'unavailable'
}

function recipientState(state: Awaited<ReturnType<typeof chatState>>): string {
  switch (state) {
    case 'behind-prompt':
      return 'The receiving chat is waiting for a person to answer a prompt.'
    case 'usage-limit':
      return 'The receiving chat is paused at a usage limit.'
    case 'failed-turn':
      return 'The receiving chat is paused after its last turn failed.'
    case 'unavailable':
    case 'elsewhere':
      return 'The receiving chat is unavailable.'
    case 'active':
      return 'The receiving chat is active. Orca cannot tell whether this request is progressing.'
    case 'idle':
    case 'unverifiable':
      return 'Orca cannot confirm progress on this request.'
  }
}

/** Only pending notices are withdrawn. Already delivered mail remains part of the chat history. */
export function retireReplyNotice(db: OrchestrationDb, id: string | null): string | undefined {
  const notice = id && db.inbox.getMessageById(id)
  if (!notice || notice.read || notice.from_handle !== REPLY_DEADLINE_SENDER) {
    return undefined
  }
  db.inbox.markAsReadAndDelivered([notice.id], {
    kind: 'dropped',
    why: 'Reply reminder no longer needed'
  })
  return notice.to_handle
}

function wakeBody(message: MessageRow, seconds: number, state: string): string {
  return [
    `Waiting ${seconds}s for a result on ${message.id}.`,
    state,
    `Review any replies. If you have the result, run orca orchestration resolve --id ${message.id}. An acknowledgment alone does not resolve it.`,
    `Your ${message.type} to ${message.to_handle} can still receive late replies. Orca has not resent or reassigned it.`
  ].join(' ')
}

export async function deliverReplyDeadline(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  row: PendingReplyDeadline
): Promise<void> {
  const message = db.inbox.getMessageById(row.message_id)
  if (!message) {
    db.messages.advanceReplyDeadline(row, null, null)
    return
  }
  // On restart the session index may not yet be installed. No agent turn is needed to read it.
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  if (!db.messages.onReplyDeadline) {
    return
  }
  const [sender, recipient] = await Promise.all([
    chatState(db, message.from_handle),
    chatState(db, message.to_handle)
  ])
  const now = Date.now()
  if (!db.messages.onReplyDeadline || now < row.next_at) {
    return
  }
  // An overdue request replaces its reminder, even if the deadline passed during the reads above.
  const overdue = now >= row.deadline_at
  const seconds = Math.floor((now - row.accepted_at) / 1000)
  const id = sender === 'elsewhere' ? null : generateId('msg')
  const claimed = db.messages.commitMessageMutation(() => {
    if (!db.messages.advanceReplyDeadline(row, overdue ? null : row.deadline_at, id)) {
      return null
    }
    const stale = retireReplyNotice(db, row.notice_id)
    if (id) {
      db.messages.insertMessage({
        id,
        from: REPLY_DEADLINE_SENDER,
        orcaAuthored: 'reply-deadline',
        aboutRequest: message.id,
        to: message.from_handle,
        subject: `${overdue ? 'Reply overdue' : 'Reply reminder'} · ${message.subject}`,
        body: wakeBody(message, seconds, recipientState(recipient))
      })
    }
    return { stale }
  })
  if (!claimed) {
    return
  }
  if (claimed.stale) {
    runtime.parts.mail.withdrawStaleChatMail([claimed.stale])
  }
  if (id) {
    runtime.parts.mail.notifyMessageArrived(message.from_handle, 'status')
  }
  if (overdue && sender !== 'active' && sender !== 'idle') {
    // No message body on a lock screen. The usual owner settings govern both desktop and phone.
    runtime.parts.events.mobileNotifications.dispatchOwnerNotice(
      {
        id: `reply-deadline:${message.id}`,
        title: botOwnerNoticeText('replyOverdue', {}),
        body: botOwnerNoticeText('replySenderUnavailable', { id: message.id, seconds })
      },
      runtime.parts.host.store?.getSettings().notifications
    )
  }
}
