// Which group request a mail to a member continues, decided once for delivery and admission.
import type { BotGroupMember, BotGroupTurn } from '../../shared/bots/bot-group'
import { BotGroupPeerScopeSchema, type BotGroupPeerScope } from '../../shared/bots/bot-group-schema'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import { readMessageSenderDispatch } from '../runtime/orchestration/db/messages/message-sender-dispatch'
import type { BotGroupRuntime } from './bot-group-runtime'
import { lineageAncestors } from './bot-item-dispatch-facts'

/** The group request a message's turns serve: its own, or the human post it continues. */
export const rootOf = (message: {
  id: string
  sequence: number
  rootRequestId?: string
  rootSequence?: number
}) => ({
  rootRequestId: message.rootRequestId ?? message.id,
  rootSequence: message.rootSequence ?? message.sequence
})

/** Mail that starts a request of its own: a change to the member's items, or a worker's report or
 *  another computer's reply that lands after the request it served was stopped, which the bot's own
 *  chat reads too. */
export type OwnRequestMail = 'items' | 'reports'

/** Own-request mail's root before its line is saved: after every earlier request. */
const ownRequestRoot = (
  groupId: string,
  member: BotGroupMember,
  kind: OwnRequestMail
): BotGroupPeerScope => ({
  id: groupId,
  rootRequestId: `${kind}:${member.sessionId}`,
  rootSequence: Number.MAX_SAFE_INTEGER,
  sourceSessionId: member.sessionId,
  targetSessionId: member.sessionId
})

/** Which own request a root is, or null for mail continuing a room request. */
export function ownRequestMail(
  root: Pick<BotGroupPeerScope, 'rootRequestId'>,
  member: BotGroupMember
): OwnRequestMail | null {
  return (
    (['items', 'reports'] as const).find(
      (kind) => root.rootRequestId === `${kind}:${member.sessionId}`
    ) ?? null
  )
}

/** Own-request mail already on a line whose turn hasn't run is that line's request, which a later
 *  Stop ends; otherwise it is a new request after the Stop. */
function ownRequest(
  groups: BotGroupRuntime,
  groupId: string,
  member: BotGroupMember,
  mailId: string,
  kind: OwnRequestMail
): BotGroupPeerScope {
  const root = ownRequestRoot(groupId, member, kind)
  const line = mailLine(groups, member, mailId)
  return line && !mailTurnRan(line.turns[0]) ? { ...root, rootSequence: line.sequence } : root
}

/** The room request owned by `member` that ran `operationId`, or a follow-up request after Stop. */
function operationRoot(
  groups: BotGroupRuntime,
  groupId: string,
  member: BotGroupMember,
  mailId: string,
  operationId: string | null
): BotGroupPeerScope | null {
  const message = operationId ? groups.store.operationMessage(operationId) : null
  const owned = message?.turns.some(
    (turn) => turn.operationId === operationId && turn.sessionId === member.sessionId
  )
  if (!message || !owned) {
    return null
  }
  const root = rootOf(message)
  // Stop ends the turn, not the workers or paired-host asks it started: their later replies wake the member.
  return root.rootSequence <= (member.stoppedThroughSequence ?? 0)
    ? ownRequest(groups, groupId, member, mailId, 'reports')
    : {
        id: message.groupId,
        ...root,
        sourceSessionId: member.sessionId,
        targetSessionId: member.sessionId
      }
}

/** The group request a mail to this member continues: a member's peer request, a reply to a
 *  cross-machine ask this member sent, a report from a worker one of this member's turns started,
 *  or a new request (a change to its items, or a late reply/report after Stop). */
export function mailRoot(
  groups: BotGroupRuntime,
  groupId: string,
  member: BotGroupMember,
  mail: Pick<MessageRow, 'id' | 'thread_id' | 'from_handle' | 'reply_to'>
): BotGroupPeerScope | null {
  if (mail.from_handle === BOT_ITEM_MAIL_SENDER) {
    return ownRequest(groups, groupId, member, mail.id, 'items')
  }
  const db = groups.runtime.getOrchestrationDb()
  const request =
    db.getBotRequest(mail.id) ?? (mail.thread_id ? db.getBotRequest(mail.thread_id) : undefined)
  if (request) {
    const parsed: unknown = JSON.parse(request.record)
    const scope = BotGroupPeerScopeSchema.safeParse(
      typeof parsed === 'object' && parsed !== null && 'group' in parsed ? parsed.group : null
    )
    return scope.success ? scope.data : null
  }
  const peerOperationId = peerAskTurn(groups, mail)
  if (peerOperationId) {
    return operationRoot(groups, groupId, member, mail.id, peerOperationId)
  }
  const operationId = workerMailTurn(groups, mail)
  if (!operationId) {
    warnUnboundWorkerMail(mail.id, workerMailDispatch(groups, mail))
  }
  return operationRoot(groups, groupId, member, mail.id, operationId)
}

/** The room turn whose cross-machine ask a mail answers: its reply, or the unpair notice on its
 *  thread. Such mail follows the turn that asked. */
export function peerAskTurn(
  groups: BotGroupRuntime,
  mail: Pick<MessageRow, 'thread_id' | 'reply_to'>
): string | null {
  return (
    (mail.reply_to ? groups.store.peerMailOperation(mail.reply_to) : null) ??
    (mail.thread_id ? groups.store.peerMailOperation(mail.thread_id) : null)
  )
}

function workerMailDispatch(
  groups: BotGroupRuntime,
  mail: Pick<MessageRow, 'id' | 'from_handle'>
): string | undefined {
  const db = groups.runtime.getOrchestrationDb()
  // A worker's final report settles its Dispatch as it lands, so its recorded sender comes first.
  return (
    readMessageSenderDispatch(db, mail.id)?.dispatchId ??
    (mail.from_handle.startsWith('dispatch:')
      ? mail.from_handle.slice('dispatch:'.length)
      : db.getActiveDispatchForIdentity(mail.from_handle)?.id)
  )
}

/** The room turn whose worker sent a mail, walking follow-up dispatch lineage. */
export function workerMailTurn(
  groups: BotGroupRuntime,
  mail: Pick<MessageRow, 'id' | 'from_handle'>
): string | null {
  const dispatch = workerMailDispatch(groups, mail)
  if (!dispatch) {
    return null
  }
  const db = groups.runtime.getOrchestrationDb()
  // A follow-up is a new Dispatch: it serves the operation its newest bound ancestor started for.
  return (
    lineageAncestors(db, dispatch)
      .map((id) => groups.store.workerOperation(id))
      .find((id) => id !== null) ?? null
  )
}

/** Whether a mail comes from work this member's turn started: a paired-host answer or owned worker. */
export function ownTurnMail(
  groups: BotGroupRuntime,
  mail: Pick<MessageRow, 'id' | 'from_handle' | 'thread_id' | 'reply_to'>
): boolean {
  return peerAskTurn(groups, mail) !== null || workerMailTurn(groups, mail) !== null
}

const warnedUnboundMail = new Set<string>()

/** Held worker mail would otherwise wait silently; say so once per mail. */
function warnUnboundWorkerMail(mailId: string, dispatchId: string | undefined): void {
  // Past the cap, stay quiet rather than re-warn a backlog on every pass.
  if (warnedUnboundMail.has(mailId) || warnedUnboundMail.size >= 1000) {
    return
  }
  warnedUnboundMail.add(mailId)
  console.warn(
    `[bot-groups] holding worker mail ${mailId}: Dispatch ${dispatchId ?? '(none)'} serves no room request`
  )
}

/** Whether a mail line's turn ran, by what the line itself saved: its reply, or its retirement. */
export function mailTurnRan(turn: BotGroupTurn | undefined): boolean {
  return (
    turn === undefined ||
    turn.reply !== undefined ||
    turn.revoked === true ||
    turn.frozenItems !== undefined
  )
}

/** The newest line a member's mail turn took `mailId` on: its id is `mail:<sessionId>:<ids>[#n]`. */
function mailLine(groups: BotGroupRuntime, member: BotGroupMember, mailId: string) {
  return groups.store.mailLine(member.sessionId, mailId)
}
