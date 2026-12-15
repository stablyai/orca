import { resolveSender } from './chat-end-sender'
import { readMessageSenderDispatch } from '../../db/messages/message-sender-dispatch'
import { getRemoteOwnedQuestion } from '../../db/remote-owned/remote-dispatch-records'
import {
  peerMailSenderLabel,
  queuePeerMailReply
} from '../../federation/peer-mail/peer-mail-delivery'
import { notifyPeerMailQueued } from '../../federation/peer-mail/peer-mail-waiters'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { OrchestrationError } from '../../orchestration-error'
import { shortHash } from '../../db/messages/short-hash'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { ChatEndDeps } from '../lifecycle/chat-end'
import type { MessageRow } from '../../db/orchestration-records'

type Group = {
  to: string
  runId?: string
  messages: string[]
  uncertain: string[]
  waits: string[]
  thread?: string
  selected?: string
  waiting: boolean
  reachable: boolean
}
export type Pending = { ids: Set<string>; generation?: number }

export function retireChatMail(input: {
  deps: ChatEndDeps
  db: OrchestrationDb
  root: string
  ids: readonly string[]
  mailboxes: Set<string>
  parked: Set<string>
  exact: Map<string, Set<string>>
  parents: Map<string, string>
  retry?: Map<string, Pending>
}) {
  const { deps, db, root, mailboxes, parents, exact } = input
  const { runtime, scheduler, reports } = deps
  const resolved = new Map<string, ReturnType<typeof resolveSender>>()
  const groups = new Map<string, Group>()
  const pending = new Map<string, Pending>()
  const cancelled: string[] = []
  const counts = new Map<string, number>()
  let paired = false
  const hold = (box: string, id: string) => {
    const group = pending.get(box) ?? {
      ids: new Set<string>(),
      generation: box.startsWith('run:')
        ? db.getRunRaw(box.slice(4))?.consumer_generation
        : undefined
    }
    group.ids.add(id)
    pending.set(box, group)
    // The grouped writer will claim this ask when its sender can be checked.
    db.db
      .prepare('UPDATE question_threads SET awaiting=NULL WHERE message_id=? AND told IS NULL')
      .run(id)
  }
  for (const mailbox of new Set([...mailboxes, ...exact.keys()])) {
    if (mailboxes.has(mailbox)) {
      db.fenceUnacknowledgedMailboxDeliveries(mailbox)
    }
    const read: string[] = []
    const park: string[] = []
    for (const m of db.getUnreadMessages(mailbox)) {
      if (exact.has(mailbox) && !exact.get(mailbox)?.has(m.id)) {
        continue
      }
      if (input.retry && input.parked.has(mailbox) && !input.retry.get(mailbox)?.ids.has(m.id)) {
        continue
      }
      const sends = db.getStructuredMailSendsForMessages([m.id])
      if (sends.some((s) => !input.ids.includes(s.session_id))) {
        continue
      }
      const q = db.getQuestionRaw(m.id)
      const remote = getRemoteOwnedQuestion(db, m.id)
      const bot = db.getBotRequest(m.id)
      const route = db.getPeerMailMessage(m.id)
      const takeover =
        mailbox.startsWith('run:') && (q?.status === 'pending' || remote?.ended === null)
      const eligible =
        !remote &&
        (!q || (!db.getFederatedDispatch(q.dispatch_id) && !q.told && q.status === 'pending')) &&
        (!bot || db.getBotRequestOutcome(m.id) === null)
      if (
        eligible &&
        route &&
        db.getPeerMailConversation(route.conversation_id)?.role === 'peer' &&
        m.type === 'question'
      ) {
        try {
          queuePeerMailReply(db, route.conversation_id, `msg_chat_end_${m.id}`, {
            senderLabel: peerMailSenderLabel(runtime, mailbox),
            fromAddress: mailbox,
            subject: 'Re: Question',
            body: 'The chat was deleted. Do not wait for a reply.',
            threadId: m.thread_id ?? m.id,
            replyTo: m.id,
            notice: { requestId: m.id }
          })
          paired = true
        } catch (error) {
          if (!(error instanceof OrchestrationError) || error.code !== 'relay_quota_exceeded') {
            throw error
          }
          hold(mailbox, m.id)
          continue
        }
      }
      if (
        eligible &&
        !route &&
        m.from_handle !== BACKGROUND_WAKE_SENDER &&
        !m.id.startsWith('msg_chat_end_') &&
        !m.id.startsWith('msg_undelivered_') &&
        !m.id.startsWith('msg_followup_') &&
        m.type !== 'heartbeat'
      ) {
        const dispatch = q?.dispatch_id ?? readMessageSenderDispatch(db, m.id)?.dispatchId
        const from = dispatch ? `dispatch:${dispatch}` : m.from_handle
        if (!mailboxes.has(from)) {
          const routeKey = JSON.stringify([from, m.run_id])
          if (!resolved.has(routeKey)) {
            resolved.set(routeKey, resolveSender(deps, db, from, m.run_id))
          }
          const wait = q && `question:${q.dispatch_id}:${q.message_id}`
          const current = resolved.get(routeKey)
          // An ask waiter may prove this Dispatch reachable after its other mail was grouped.
          const recipient =
            current ??
            (from.startsWith('dispatch:') ? { key: from, to: from, runId: m.run_id } : null)
          if (recipient === 'unverifiable') {
            hold(mailbox, m.id)
            continue
          }
          if (recipient && !mailboxes.has(recipient.to) && !input.ids.includes(recipient.key)) {
            const { key, to, runId } = recipient
            const group: Group = groups.get(key) ?? {
              to,
              runId,
              messages: [],
              uncertain: [],
              waits: [],
              reachable: false,
              waiting: false
            }
            group.reachable ||= Boolean(
              current || (wait && runtime.hasMessageWaiterFor(wait, 'status'))
            )
            group.waiting ||= Boolean(
              q || bot || parents.has(key) || runtime.hasMessageWaiterFor(to, 'escalation')
            )
            if (wait) {
              group.waits.push(wait)
              if (!group.thread || runtime.hasMessageWaiterFor(wait, 'status')) {
                group.thread = m.id
                group.selected = wait
                group.to = from
                group.runId = m.run_id
              }
            }
            const uncertain = sends.length > 0 && !!m.whole_offer_operation_id
            const list = uncertain ? group.uncertain : group.messages
            list.push(m.id)
            groups.set(key, group)
          }
        }
      }
      if (eligible && q) {
        db.db
          .prepare(
            "UPDATE question_threads SET told='dropped', awaiting=NULL WHERE message_id=? AND status='pending' AND told IS NULL"
          )
          .run(m.id)
      }
      if (eligible && bot) {
        db.recordBotRequestOutcome(m.id, 'dropped')
      }
      for (const row of sends) {
        db.retireStructuredMailSend(row, { read: false, taker: null })
      }
      cancelled.push(m.id)
      if (takeover || input.parked.has(mailbox)) {
        park.push(m.id)
      } else {
        read.push(m.id)
      }
    }
    for (const row of db.getStructuredMailSends(mailbox)) {
      if (
        input.ids.includes(row.session_id) &&
        !pending.get(mailbox)?.ids.has(row.message_id) &&
        !db.areUnreadMessages(mailbox, [row.message_id])
      ) {
        db.retireStructuredMailSend(row, { read: false, taker: null })
      }
    }
    if (read.length) {
      db.markAsReadAndDelivered(read, { kind: 'dropped', why: 'chat-deleted' })
    }
    if (park.length) {
      db.markAsDelivered(park, mailbox)
    }
  }
  const notices: { message?: MessageRow; group: Group }[] = []
  for (const [sender, group] of groups) {
    const { to, runId, messages, thread } = group
    if (group.waiting) {
      messages.push(...group.uncertain)
    }
    const n = messages.length
    if (!n || !group.reachable) {
      continue
    }
    const parent = parents.get(sender)
    if (parent) {
      counts.set(parent, n)
      notices.push({ group })
      continue
    }
    const id = `msg_chat_end_${shortHash([root, sender, messages.sort()])}`
    if (!db.getMessageById(id)) {
      const message = db.insertMessage({
        id,
        from: `orca_session_id:${root}`,
        to,
        runId,
        type: thread ? 'status' : 'escalation',
        threadId: thread,
        replyTo: thread,
        subject: 'Chat deleted',
        body: `The chat was deleted with ${n} of your messages pending. Do not wait for a reply. Send the work to another agent if needed.`
      })
      notices.push({ message, group })
    }
  }
  return {
    pending,
    counts,
    publish() {
      cancelled.forEach((id) => scheduler.cancelEscalation(id))
      if (paired) {
        notifyPeerMailQueued(db.db)
      }
      for (const { message, group } of notices) {
        const taken = group.selected && runtime.notifyMessageWaiters(group.selected)
        for (const wait of group.waits) {
          if (wait !== group.selected) {
            runtime.notifyMessageWaiters(wait)
          }
        }
        if (!message || taken) {
          continue
        }
        const retry = async () => {
          if (reports.getDb() !== db) {
            return false
          }
          const current = db.getMessageById(message.id)
          if (
            !current ||
            current.read ||
            current.delivered_at ||
            current.delivery_contract !== 'current_delivery'
          ) {
            return false
          }
          reports.notify(current.to_handle, current.type, current.id)
          return true
        }
        if (message.type === 'status') {
          scheduler.retryGoneReport(message.id, retry)
        }
        try {
          reports.notify(message.to_handle, message.type, message.id)
        } catch {
          scheduler.retryGoneReport(message.id, retry)
        }
      }
    }
  }
}
