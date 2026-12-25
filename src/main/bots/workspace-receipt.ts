import {
  WORKSPACE_SESSION,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../shared/bots/bot-group'
import type { BotGroupRuntime } from './bot-group-runtime'
import { workspaceExecution } from './bot-workspace-execution'
import { hasAttachmentStoreReference } from './bot-attachment-images'

export function applyBotGroupTurnReply<
  TTurn extends {
    operationId: string
    reply?: string | null
    outcome?: unknown
    durationMs?: number
  },
  TMessage extends { turns: readonly TTurn[] }
>(
  source: TMessage,
  currentTurn: TTurn,
  operationId: string,
  nextReply: string | null,
  ended: { outcome?: unknown; durationMs?: number }
): { nextRecord: TMessage; turnChanged: boolean } {
  const nextTurn = {
    ...currentTurn,
    reply: nextReply,
    ...(ended.outcome !== undefined ? { outcome: ended.outcome } : {}),
    ...(ended.durationMs !== undefined ? { durationMs: ended.durationMs } : {})
  }
  const nextRecord = {
    ...source,
    turns: source.turns.map((candidate) =>
      candidate.operationId === operationId ? nextTurn : candidate
    )
  }
  const turnChanged =
    currentTurn.reply !== nextTurn.reply ||
    currentTurn.outcome !== nextTurn.outcome ||
    currentTurn.durationMs !== nextTurn.durationMs
  return { nextRecord, turnChanged }
}

export function settleWithWorkspaceReceipt(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  turnId: string,
  text: string | undefined,
  endsHere: boolean,
  applyTransaction: (confirmDelivery: () => void) => boolean
): { blocked: boolean; changed: boolean; handOffAllowed: boolean } {
  const delivery = text && endsHere ? workspaceReceipt(groups, message, turn, turnId, text) : null
  if (delivery && !delivery.admit()) {
    return { blocked: true, changed: false, handOffAllowed: false }
  }
  let changed = false
  groups.store.transaction(() => {
    if (delivery && !delivery.admit()) {
      return
    }
    changed = applyTransaction(() => {
      if (delivery && !delivery.confirm()) {
        throw new Error('Group receipt needs verification.')
      }
    })
  })
  return { blocked: false, changed, handOffAllowed: !delivery || delivery.applied() }
}

export function confirmWorkspaceDelivery(delivery: ReturnType<typeof workspaceReceipt>): void {
  if (delivery && !delivery.confirm()) {
    throw new Error('Group receipt needs verification.')
  }
}

export function prepareWorkspaceReceipt(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  turnId: string,
  text: string | undefined,
  endsHere: boolean
) {
  const delivery = text && endsHere ? workspaceReceipt(groups, message, turn, turnId, text) : null
  if (delivery && !delivery.admit()) {
    return { blocked: true as const, delivery: null }
  }
  return { blocked: false as const, delivery }
}

/** Reserve once before delivery. Reconcile the stored result under the original
 * operation and native turn, even if the first commit lost its acknowledgement. */
export function workspaceReceipt(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  turnId: string,
  text: string
) {
  if (!turn.sessionId.startsWith(WORKSPACE_SESSION)) {
    return null
  }
  const { operationId: op, sessionId } = turn
  const { db } = groups.db
  const root = message.rootRequestId ?? message.id
  const group = message.groupId
  const lookup = db.prepare('SELECT * FROM bot_workspace_receipts WHERE operation=?')
  const mark = db.prepare(
    "UPDATE bot_workspace_receipts SET status='stored' WHERE operation=? AND turn_id=? AND session_id=? AND status='pending'"
  )
  let applied = false
  function read() {
    const source = groups.store.operationMessage(op)
    if (
      !source ||
      source.id !== message.id ||
      source.groupId !== group ||
      source.threadId !== message.threadId ||
      (source.rootRequestId ?? source.id) !== root
    ) {
      return
    }
    return source.turns.find(
      (t) =>
        t.operationId === op && t.sessionId === sessionId && t.botId === turn.botId && !t.revoked
    )
  }
  return {
    applied: () => applied,
    admit() {
      const current = read()
      if (!current) {
        return false
      }
      db.prepare("INSERT OR IGNORE INTO bot_workspace_receipts VALUES(?,?,?,?,?,?,'pending')").run(
        op,
        turnId,
        sessionId,
        root,
        group,
        message.id
      )
      const row = lookup.get(op)
      if (
        !row ||
        row.turn_id !== turnId ||
        row.session_id !== sessionId ||
        row.root !== root ||
        row.message !== message.id ||
        row.group_id !== group
      ) {
        return false
      }
      if (current.reply === text) {
        mark.run(op, turnId, sessionId)
        return false
      }
      if (
        row.status !== 'pending' ||
        current.reply != null ||
        current.error ||
        hasAttachmentStoreReference(text)
      ) {
        return false
      }
      const room = groups.store.room(group, message.threadId)
      const post = db
        .prepare('SELECT members FROM bot_group_workspace_posts WHERE message_id=? AND group_id=?')
        .get(root, group)
      if (!post || room.remoteMembers?.length) {
        return false
      }
      const audience: string[][] = JSON.parse(String(post.members))
      if (
        audience.length !== room.members.length ||
        !room.members.every((m) =>
          audience.some(([bot, seat]) => bot === m.botId && seat === m.sessionId)
        )
      ) {
        return false
      }
      try {
        const route = workspaceExecution(groups.db, sessionId).route
        return (
          route.groupId === group &&
          route.roomId === (message.threadId ?? group) &&
          room.members.some(
            (m) =>
              m.sessionId === route.member &&
              m.botId === turn.botId &&
              (m.stoppedThroughSequence ?? 0) < (message.rootSequence ?? message.sequence)
          )
        )
      } catch {
        return false
      }
    },
    confirm() {
      applied = read()?.reply === text && Number(mark.run(op, turnId, sessionId).changes) === 1
      return applied
    }
  }
}
