import type { AgentJournalSubmission } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { botGroupSendOperation } from '../../../shared/bots/groups/bot-group'
import type {
  BotGroupMessage,
  BotGroupReplyOrder,
  BotGroupTurn
} from '../../../shared/bots/groups/bot-group-schema'
import type { BotGroupRuntime } from './bot-group-runtime'

/**
 * Finds the latest unsettled `mailFollowUp` row steered into an earlier non-`mailFollowUp` turn
 * running on `sessionId`, so its completed reply can be posted at the bottom of the room.
 */
export function findSteeredMailFollowUp(
  groups: BotGroupRuntime,
  snapshot: { submissions: readonly AgentJournalSubmission[] },
  turnItemId: string,
  sessionId: string,
  groupId: string,
  threadId: string | undefined
): BotGroupMessage | null {
  let latest: BotGroupMessage | null = null
  for (const submission of snapshot.submissions) {
    if (
      submission.dispatchState !== 'accepted' ||
      submission.answeredInTurn?.via !== 'steer' ||
      submission.answeredInTurn.turnItemId !== turnItemId
    ) {
      continue
    }
    const steeredOp = botGroupSendOperation(submission)
    const candidate = groups.store.operationMessage(steeredOp)
    if (
      !candidate?.mailFollowUp ||
      candidate.groupId !== groupId ||
      candidate.threadId !== threadId ||
      candidate.turns.length !== 1 ||
      candidate.turns[0]!.sessionId !== sessionId ||
      candidate.turns[0]!.revoked ||
      candidate.turns[0]!.reply != null
    ) {
      continue
    }
    if (!latest || candidate.sequence > latest.sequence) {
      latest = candidate
    }
  }
  return latest
}

/** Posts a detached room reply wake on the steered `mailFollowUp` row and clears `openerKeepsTurn`. */
export function settleSteeredMailFollowUp(
  groups: BotGroupRuntime,
  steeredFollowUp: BotGroupMessage,
  place: BotGroupReplyOrder,
  nextReply: string,
  ended: Pick<BotGroupTurn, 'outcome' | 'durationMs'>
): boolean {
  const freshSteered = groups.store.message(steeredFollowUp.id)
  const steeredTurn = freshSteered?.turns.length === 1 ? freshSteered.turns[0] : null
  if (!freshSteered || !steeredTurn || steeredTurn.revoked || steeredTurn.reply != null) {
    return false
  }
  const { openerKeepsTurn: _openerKeepsTurn, ...steeredBase } = steeredTurn
  const updatedSteered: BotGroupMessage = {
    ...freshSteered,
    turns: [
      {
        ...steeredBase,
        reply: nextReply,
        ...(ended.outcome !== undefined ? { outcome: ended.outcome } : {}),
        ...(ended.durationMs !== undefined ? { durationMs: ended.durationMs } : {})
      }
    ]
  }
  if (!groups.store.roomReplies.postBotGroupReply(updatedSteered, place, nextReply)) {
    return false
  }
  groups.store.update(updatedSteered)
  return true
}

/** Resolves the detached reply anchor for a direct `mailFollowUp` or a steered one. */
export async function resolveReplyPlacement(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  snapshot: { submissions: readonly AgentJournalSubmission[] },
  turnItemId: string,
  sessionId: string,
  at: number,
  tie: number,
  isCurrent: () => boolean
): Promise<{
  steeredFollowUp: BotGroupMessage | null
  place: BotGroupReplyOrder | null
  current: boolean
}> {
  const { groupId, threadId } = message
  const steeredFollowUp = message.mailFollowUp
    ? null
    : findSteeredMailFollowUp(groups, snapshot, turnItemId, sessionId, groupId, threadId)
  if (!message.mailFollowUp && !steeredFollowUp) {
    return { steeredFollowUp: null, place: null, current: true }
  }
  const anchor = await groups.store.roomReplies.findBotGroupReplyAnchor(
    groupId,
    threadId,
    at,
    isCurrent
  )
  if (!isCurrent()) {
    return { steeredFollowUp, place: null, current: false }
  }
  const seq = (steeredFollowUp ?? message).sequence
  const place = anchor === undefined ? null : { after: Math.max(seq, anchor), reply: at, tie }
  return { steeredFollowUp, place, current: true }
}

/** Posts a room reply wake against either a steered `mailFollowUp` row or the opener row. */
export function postResolvedGroupReply(
  groups: BotGroupRuntime,
  steeredFollowUp: BotGroupMessage | null,
  updated: BotGroupMessage,
  place: BotGroupReplyOrder | null,
  finished: { text: string } | null,
  ended: Pick<BotGroupTurn, 'outcome' | 'durationMs'>
): 'ok' | 'changed' | 'abort' {
  if (steeredFollowUp) {
    return place &&
      finished &&
      settleSteeredMailFollowUp(groups, steeredFollowUp, place, finished.text, ended)
      ? 'changed'
      : 'ok'
  }
  return place && !groups.store.roomReplies.postBotGroupReply(updated, place, finished?.text)
    ? 'abort'
    : 'ok'
}
