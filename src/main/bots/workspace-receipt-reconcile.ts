import type { BotGroupRuntime } from './bot-group-runtime'
import { verifyWorkspaceExecutionOnDisk } from './bot-workspace-execution'
import { hasAttachmentStoreReference } from './bot-attachment-images'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'

export type WorkspaceReceiptVerifyResult = {
  state: 'stored' | 'missing_in_group' | 'not_found'
  operation: string
  messageId?: string
  deliveredInGroup: boolean
  canRedeliver: boolean
}

/** Reconcile a pending delivery receipt against the original group message:
 * if the original group already saved turn.reply, atomically upgrade status to 'stored';
 * otherwise report 'missing_in_group' with whether safe re-verified redelivery is eligible. */
export async function reconcileWorkspaceReceipt(
  groups: BotGroupRuntime,
  groupId: string,
  operationId: string
): Promise<WorkspaceReceiptVerifyResult> {
  return runKeyedSerializedOperation(groups.queues, groupId, async () => {
    const { db } = groups.db
    const rec = db
      .prepare(
        'SELECT operation, turn_id, session_id, root, group_id, message, status FROM bot_workspace_receipts WHERE operation=? AND group_id=?'
      )
      .get(operationId, groupId)
    const msg = groups.store.operationMessage(operationId)
    const turn = msg?.turns.find((t) => t.operationId === operationId)
    if (!rec) {
      return {
        state: turn?.reply ? 'stored' : 'not_found',
        operation: operationId,
        messageId: msg?.id,
        deliveredInGroup: Boolean(turn?.reply),
        canRedeliver: false
      }
    }
    const provenanceMatches =
      Boolean(msg && turn) &&
      String(rec.message) === msg!.id &&
      String(rec.session_id) === turn!.sessionId &&
      String(rec.root) === (msg!.rootRequestId ?? msg!.id) &&
      String(rec.group_id) === msg!.groupId
    if (
      rec.status === 'stored' &&
      turn?.reply &&
      provenanceMatches &&
      !hasAttachmentStoreReference(turn.reply)
    ) {
      return {
        state: 'stored',
        operation: operationId,
        messageId: String(rec.message),
        deliveredInGroup: true,
        canRedeliver: false
      }
    }
    if (turn?.reply && !turn.revoked) {
      if (!provenanceMatches || hasAttachmentStoreReference(turn.reply)) {
        return {
          state: 'missing_in_group',
          operation: operationId,
          messageId: String(rec.message),
          deliveredInGroup: false,
          canRedeliver: false
        }
      }
      db.prepare(
        "UPDATE bot_workspace_receipts SET status='stored' WHERE operation=? AND group_id=? AND status='pending'"
      ).run(operationId, groupId)
      groups.changed(groupId)
      return {
        state: 'stored',
        operation: operationId,
        messageId: String(rec.message),
        deliveredInGroup: true,
        canRedeliver: false
      }
    }
    let canRedeliver = false
    if (msg && turn && !turn.revoked && !turn.error) {
      try {
        const room = groups.store.room(groupId, msg.threadId)
        const post = db
          .prepare(
            'SELECT members FROM bot_group_workspace_posts WHERE message_id=? AND group_id=?'
          )
          .get(String(rec.root), groupId)
        if (post && !room.remoteMembers?.length) {
          const audience: string[][] = JSON.parse(String(post.members))
          const sameAudience =
            audience.length === room.members.length &&
            room.members.every((m) =>
              audience.some(([bot, seat]) => bot === m.botId && seat === m.sessionId)
            )
          if (sameAudience) {
            const route = (await verifyWorkspaceExecutionOnDisk(groups.db, String(rec.session_id)))
              .route
            canRedeliver =
              route.groupId === groupId &&
              route.roomId === (msg.threadId ?? groupId) &&
              room.members.some(
                (m) =>
                  m.sessionId === route.member &&
                  m.botId === turn.botId &&
                  (m.stoppedThroughSequence ?? 0) < (msg.rootSequence ?? msg.sequence)
              )
          }
        }
      } catch {
        canRedeliver = false
      }
    }
    return {
      state: 'missing_in_group',
      operation: operationId,
      messageId: String(rec.message),
      deliveredInGroup: false,
      canRedeliver
    }
  })
}

/** Re-verify authority & audience and trigger settlement of an already-completed turn back to its original group without re-running the task. */
export async function redeliverWorkspaceReceipt(
  groups: BotGroupRuntime,
  groupId: string,
  operationId: string
): Promise<WorkspaceReceiptVerifyResult> {
  const checked = await reconcileWorkspaceReceipt(groups, groupId, operationId)
  if (checked.state === 'stored') {
    return checked
  }
  if (!checked.canRedeliver) {
    throw new Error('Original group permissions or audience changed; cannot redeliver.')
  }
  const { db } = groups.db
  const rec = db
    .prepare(
      'SELECT turn_id, session_id, message FROM bot_workspace_receipts WHERE operation=? AND group_id=? AND status=?'
    )
    .get(operationId, groupId, 'pending')
  if (!rec) {
    return reconcileWorkspaceReceipt(groups, groupId, operationId)
  }
  const msg = groups.store.operationMessage(operationId)
  const turn = msg?.turns.find((t) => t.operationId === operationId)
  if (msg && turn && turn.reply && hasAttachmentStoreReference(turn.reply)) {
    throw new Error('Attachments cannot be verified for automatic redelivery.')
  }
  const { resumeBotGroupReplies } = await import('./bot-group-latest')
  await resumeBotGroupReplies(groups, () => !groups.db.isClosed, false)
  return reconcileWorkspaceReceipt(groups, groupId, operationId)
}
