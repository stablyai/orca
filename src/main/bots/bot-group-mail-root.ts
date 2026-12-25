// Which group request a mail to a member continues, decided once for delivery and admission.
import {
  isBotGroupMemberSession,
  WORKSPACE_SESSION,
  type BotGroupMember,
  type BotGroupTurn
} from '../../shared/bots/bot-group'
import { isWorkspaceSessionRevoked } from '../runtime/orchestration/db/bot-groups/bot-group-workspace-stops'
import { BotGroupPeerScopeSchema, type BotGroupPeerScope } from '../../shared/bots/bot-group-schema'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import { readMessageSenderDispatch } from '../runtime/orchestration/db/messages/message-sender-dispatch'
import { botHomeOfChat } from './access/bot-conversation-acts-for'
import { isBotAnswer } from './bot-group-remote-answers'
import type { BotGroupRuntime } from './bot-group-runtime'
import { lineageAncestors } from './bot-item-dispatch-facts'
import { botOfSession } from './bot-session-tabs'
import { parseOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'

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

/** Mail that starts a request of its own: a change to the member's items, a worker's report or
 *  another computer's reply that lands after the request it served was stopped, which the bot's own
 *  chat reads too, or the same bot's request from one of its other chats. */
export type OwnRequestMail = 'items' | 'reports' | 'chat'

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
    (['items', 'reports', 'chat'] as const).find(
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
  operationId: string | null,
  retirement?: (root: BotGroupPeerScope) => void
): BotGroupPeerScope | null {
  const message = operationId ? groups.store.operationMessage(operationId) : null
  const owned = message?.turns.some(
    (turn) => turn.operationId === operationId && turn.sessionId === member.sessionId
  )
  if (!message || !owned) {
    return null
  }
  const root = rootOf(message)
  // A stopped or revoked workspace chain must never be reclassified as a fresh request.
  const workspaceSession = member.sessionId.startsWith(WORKSPACE_SESSION)
  const workspaceEnded =
    workspaceSession &&
    (root.rootSequence <= (member.stoppedThroughSequence ?? 0) ||
      isWorkspaceSessionRevoked(groups.db, member.sessionId))
  if (workspaceEnded) {
    if (retirement && message.groupId === groupId) {
      const original = groups.store.message(root.rootRequestId)
      const route = groups.db.getWorkspaceSession(member.sessionId)
      if (
        original?.groupId === groupId &&
        !original.rootRequestId &&
        original.sequence === root.rootSequence &&
        original.threadId === message.threadId &&
        route?.groupId === groupId &&
        route.roomId === (message.threadId ?? groupId) &&
        route.botId === member.botId
      ) {
        retirement({
          id: groupId,
          ...root,
          sourceSessionId: member.sessionId,
          targetSessionId: member.sessionId
        })
      }
    }
    return null
  }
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

function requestScope(request: { record: string }): BotGroupPeerScope | null {
  const parsed: unknown = JSON.parse(request.record)
  const scope = BotGroupPeerScopeSchema.safeParse(
    typeof parsed === 'object' && parsed !== null && 'group' in parsed ? parsed.group : null
  )
  return scope.success ? scope.data : null
}

/** Whether `from` is one of this bot's owner chats outside any room, as the send itself required. */
function sentByOwnOtherChat(
  groups: BotGroupRuntime,
  member: BotGroupMember,
  from: string
): boolean {
  const sessionId = parseOrcaSessionAddress(from)
  if (!sessionId || isBotGroupMemberSession(sessionId)) {
    return false
  }
  const bot = botOfSession(groups.runtime.bots, sessionId)
  return bot?.id === member.botId && botHomeOfChat(groups.runtime, bot, sessionId) === 'owner'
}

/** The group request a mail to this member continues: a member's peer request, a reply to mail
 *  this member sent from a room turn, a report from a worker one of this member's turns started,
 *  or a new request (a change to its items, a late reply/report after Stop, or the same bot's
 *  request from another of its chats). */
export function mailRoot(
  groups: BotGroupRuntime,
  groupId: string,
  member: BotGroupMember,
  mail: Pick<MessageRow, 'id' | 'thread_id' | 'from_handle' | 'reply_to'>,
  retirement?: (root: BotGroupPeerScope) => void
): BotGroupPeerScope | null {
  if (mail.from_handle === BOT_ITEM_MAIL_SENDER) {
    return ownRequest(groups, groupId, member, mail.id, 'items')
  }
  const db = groups.runtime.getOrchestrationDb()
  const direct = db.getBotRequest(mail.id)
  const request = direct ?? (mail.thread_id ? db.getBotRequest(mail.thread_id) : undefined)
  if (request) {
    const scope = requestScope(request)
    if (scope) {
      return scope
    }
    // Only the bot's own other chats send it unscoped requests; a reply on that thread must too.
    const fromOwnChat =
      request.from_bot_id === member.botId &&
      request.to_bot_id === member.botId &&
      (direct !== undefined || sentByOwnOtherChat(groups, member, mail.from_handle))
    return fromOwnChat ? ownRequest(groups, groupId, member, mail.id, 'chat') : null
  }
  const peerOperationId = peerAskTurn(groups, mail)
  if (peerOperationId) {
    return operationRoot(groups, groupId, member, mail.id, peerOperationId, retirement)
  }
  // A worker's final report settles its Dispatch as it lands, so its recorded sender comes first.
  const dispatch =
    readMessageSenderDispatch(db, mail.id)?.dispatchId ??
    (mail.from_handle.startsWith('dispatch:')
      ? mail.from_handle.slice('dispatch:'.length)
      : db.getActiveDispatchForIdentity(mail.from_handle)?.id)
  // A follow-up is a new Dispatch: it serves the operation its newest bound ancestor started for.
  const operationId = dispatch
    ? (lineageAncestors(db, dispatch)
        .map((id) => groups.store.workerOperation(id))
        .find((id) => id !== null) ?? null)
    : null
  if (!operationId) {
    warnUnboundMail(mail.id, dispatch)
  }
  return operationRoot(groups, groupId, member, mail.id, operationId, retirement)
}

/** The member session whose reply this mail is, or null for Orca's own notice about a request. */
export function mailAnswererSession(
  groups: BotGroupRuntime,
  mail: Pick<MessageRow, 'thread_id' | 'reply_to' | 'payload'>,
  root: BotGroupPeerScope
): string | null {
  // A question sent inside an older thread keeps that thread, so only `reply_to` names it.
  const repliedTo = mail.reply_to ?? mail.thread_id
  const request = repliedTo ? groups.runtime.getOrchestrationDb().getBotRequest(repliedTo) : null
  if (!repliedTo || !request) {
    return root.targetSessionId
  }
  return isBotAnswer(mail, repliedTo) ? (requestScope(request)?.targetSessionId ?? null) : null
}

/** The room turn whose sent mail this mail answers: its reply, or the unpair notice on its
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

const warnedUnboundMail = new Set<string>()

/** Held mail would otherwise wait silently; say so once per mail. */
function warnUnboundMail(mailId: string, dispatchId: string | undefined): void {
  // Past the cap, stay quiet rather than re-warn a backlog on every pass.
  if (warnedUnboundMail.has(mailId) || warnedUnboundMail.size >= 1000) {
    return
  }
  warnedUnboundMail.add(mailId)
  console.warn(
    `[bot-groups] holding mail ${mailId}: ${dispatchId ? `Dispatch ${dispatchId} serves no room request` : 'it answers no room turn and came from no Dispatch'}`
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
