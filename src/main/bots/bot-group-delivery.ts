import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import type { z } from 'zod'
import {
  isBotGroupMemberSession,
  type BotGroupMessage,
  type BotGroupSend,
  type BotGroupTurn
} from '../../shared/bots/bot-group'
import { botGroupAudience } from '../../shared/bots/bot-group-mentions'
import { cutBotGroupThreadTitle } from '../../shared/bots/bot-group-schema'
import { stripSentImagePromptMarkers } from '../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import * as attachments from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { hasAttachmentStoreReference } from './bot-attachment-images'
import { admitBotGroupMessageAttachments, botGroupMessageSummary } from './bot-group-attachments'
import { requireStructuredHost } from './bot-chat-session'
import { assertBotRunWanted, botRunAdmission, type BotRunFields } from './bot-run-message-body'
import { requireGroupBots } from './bot-group-membership'
import type { BotGroupRuntime } from './bot-group-runtime'
import { settleDeadGroupMailTurns } from './bot-group-dead-mail-turns'
import { reserveGroupTurns, withRoomReservation } from './bot-group-turn-reservation'
import { groupOperationTurn, isGroupTurnStopped } from './bot-group-stopped-turn'
import { botGroupTurnBody } from './bot-group-turn-body'
import { BotSwitchStoreRetired, waitForBotSwitch } from './bot-switch-journal'
import { sendGroupTurnInMode } from './bot-group-follow-up-delivery'
import { deliverRemoteAsks } from './bot-group-remote'
import { collectRemoteAnswers, presentPageAnswers } from './bot-group-remote-answers'
import { remoteAsksFor } from './bot-group-remote-question'
import { presentBotGroupPageMessage } from './bot-group-turn-rows'

export type SendBotGroupMessageOptions = {
  /** This host's own window sent: local dropped images are copied into the store. */
  local?: boolean
}

export async function sendBotGroupMessage(
  groups: BotGroupRuntime,
  input: z.infer<typeof BotGroupSend>,
  options: SendBotGroupMessageOptions = {}
): Promise<BotGroupMessage> {
  // The remote questions of a post stored by this call; a replayed send dispatches none.
  let remoteBodies: Map<string, string> | null = null
  const message = await withRoomReservation(groups, input.groupId, async () => {
    const existing = groups.store.message(input.messageId)
    if (existing) {
      if (
        existing.groupId !== input.groupId ||
        existing.threadId !== input.threadId ||
        existing.text !== input.text ||
        (existing.images?.length ?? 0) !== (input.images?.length ?? 0)
      ) {
        throw new BotFailureError('groupMessageIdReused')
      }
      return existing
    }
    const group = groups.store.room(input.groupId, input.threadId)
    if (group.revision !== input.revision) {
      throw new BotFailureError('groupChangedBeforeSend')
    }
    if (group.members.length === 0) {
      throw new BotFailureError('groupEmptyBeforeSend')
    }
    const bots = requireGroupBots(
      groups,
      group.members.map((member) => member.botId)
    )
    const requestedImages = input.images ?? []
    const audience = botGroupAudience(
      stripSentImagePromptMarkers(input.text, requestedImages.length),
      group,
      bots
    )
    if (requestedImages.length > 0 || hasAttachmentStoreReference(input.text)) {
      await groups.runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
    }
    const images = await admitBotGroupMessageAttachments(
      {
        store: attachments.getAgentSessionAttachmentStore(),
        local: options.local === true,
        claim: attachments.getAgentSessionAttachmentClaimer(),
        memberSessionIds: group.members.map((member) => member.sessionId)
      },
      input.text,
      requestedImages
    )
    const { turns, contexts, history, completed } = await reserveGroupTurns(
      groups,
      group,
      input.threadId,
      bots,
      audience
    )
    const remote = remoteAsksFor(
      group,
      audience,
      history,
      completed,
      { id: input.messageId, text: input.text, images },
      groups.store.get(group.id).name
    )
    const stored = groups.store.append(
      {
        id: input.messageId,
        groupId: group.id,
        ...(input.threadId ? { threadId: input.threadId } : {}),
        author: { kind: 'owner' },
        text: input.text,
        ...(input.followUps ? { followUps: input.followUps } : {}),
        ...(images.length > 0 ? { images } : {}),
        createdAt: Date.now(),
        turns,
        ...(remote ? { remoteAsks: remote.asks } : {})
      },
      contexts
    )
    groups.store.setLatest(
      group.id,
      { authorName: null, text: botGroupMessageSummary(stored), at: stored.createdAt },
      { post: stored.sequence }
    )
    if (input.threadId) {
      titleThread(groups, input.threadId, stored)
    }
    remoteBodies = remote?.bodies ?? null
    return stored
  })
  // Marks its asks in flight before any reader can see the post.
  void deliverRemoteAsks(groups, message, remoteBodies)
  groups.changed(message.groupId)
  for (const turn of message.turns) {
    void deliverTurn(groups, message, turn)
  }
  return message
}

/** A thread is named by its first post, cut to one line, unless its owner named it first. */
function titleThread(groups: BotGroupRuntime, threadId: string, message: BotGroupMessage): void {
  const group = groups.store.get(message.groupId)
  if (group.threads?.find((thread) => thread.id === threadId)?.title) {
    return
  }
  const title = cutBotGroupThreadTitle(botGroupMessageSummary(message))
  const titled = {
    ...group,
    threads: group.threads?.map((thread) =>
      thread.id === threadId ? { ...thread, title } : thread
    )
  }
  groups.store.put(titled)
  groups.named(titled)
}

export function assertGroupQueuedMessageAllowed(
  groups: BotGroupRuntime,
  sessionId: string,
  operationId: string
): void {
  if (!isBotGroupMemberSession(sessionId)) {
    return
  }
  const found = groupOperationTurn(groups, sessionId, operationId)
  if (!found) {
    throw new BotFailureError('groupRequestUnverifiable')
  }
  try {
    assertTurnActive(groups, found.message, found.turn)
  } catch (error) {
    recordTurnError(groups, found.message.id, operationId, error)
    groups.changed(found.message.groupId)
    throw error
  }
}

function assertTurnActive(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  run?: BotRunFields
): void {
  assertBotRunWanted(run)
  if (isGroupTurnStopped(groups, message, turn)) {
    throw new BotFailureError('groupTurnInactive')
  }
  const bot = groups.runtime.bots.list().find((bot) => bot.id === turn.botId)
  if (!bot || bot.paused || !groups.runtime.bots.enabled()) {
    throw new BotFailureError('groupBotUnavailable')
  }
}

export function recordTurnError(
  groups: BotGroupRuntime,
  messageId: string,
  operationId: string,
  error: unknown
): void {
  const current = groups.store.message(messageId)
  if (current) {
    groups.store.update({
      ...current,
      turns: current.turns.map((item) =>
        item.operationId === operationId
          ? {
              ...item,
              error: error instanceof Error ? error.message : String(error),
              ...(error instanceof BotFailureError ? { failure: error.data.botFailure } : {})
            }
          : item
      )
    })
  }
}

/** Resolves to the sent body's fingerprint once the member's session took the turn. `run`: the
 *  automation run this post is, sent as that run like a run in any other chat. */
export async function deliverTurn(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  run?: BotRunFields
): Promise<string | undefined> {
  const context = groups.store.pendingContext(turn.operationId)
  if (context === null || groups.deliveries.has(turn.operationId)) {
    return undefined
  }
  let retired = false
  groups.deliveries.add(turn.operationId)
  try {
    const host = await requireStructuredHost(groups.runtime)
    await waitForBotSwitch(host.deps.store, turn.sessionId)
    if (await (await host.journalReads(turn.sessionId)).operationSent(turn.operationId)) {
      return undefined
    }
    const beforeRun = () => assertTurnActive(groups, message, turn, run)
    beforeRun()
    // A hand-off serves the person's post it continues, whose words and images it carries.
    const root = message.mentioned && message.rootRequestId
    const original = (root && groups.store.message(root)) || message
    const body = botGroupTurnBody({
      message,
      original,
      botName: turn.botName,
      roomName: groups.store.get(message.groupId).name,
      context,
      run
    })
    const outcome = await sendGroupTurnInMode(groups, message, run, {
      kind: 'structured-session',
      host,
      sessionId: turn.sessionId,
      callerKey: `bot-group:${message.threadId ?? message.groupId}:${turn.botId}`,
      turn: {
        body,
        operationId: turn.operationId,
        expectedRuntimeFence: host.deps.store.requireWritableRecord(turn.sessionId).lease
          .runtimeFence,
        personsMessage: true,
        beforeRun,
        ...botRunAdmission(run, beforeRun, turn.sessionId, turn.operationId, body)
      }
    })
    if (outcome.kind === 'refused') {
      throw new Error(outcome.refusal.message)
    }
    return agentSessionSendBodyFingerprint(turn.sessionId, body)
  } catch (error) {
    // No native send was attempted. The next host revalidates the same operation ID.
    retired = error instanceof BotSwitchStoreRetired
    if (!retired) {
      recordTurnError(groups, message.id, turn.operationId, error)
    }
    return undefined
  } finally {
    groups.deliveries.delete(turn.operationId)
    if (!retired) {
      groups.store.delivered([turn.operationId])
      groups.changed(message.groupId)
    }
  }
}

/** At startup: a crash between reservation and native admission replays the same operation,
 *  never a fresh turn. */
export function resumePendingGroupDeliveries(groups: BotGroupRuntime): void {
  const pending = groups.runtime.bots.enabled() ? groups.store.pending() : []
  for (const { message, turn } of pending) {
    void deliverTurn(groups, message, turn)
  }
}

// Why: a page rides in one 4 MiB remote reply with the group record; the same scale as a replies batch.
const BOT_GROUP_PAGE_BUDGET = 1024 * 1024

/** One room's latest page: its newest posts that fit the page budget, at least one. Its `group`
 *  carries that room's member sessions. */
export function readBotGroup(
  groups: BotGroupRuntime,
  groupId: string,
  beforeSequence?: number,
  threadId?: string
) {
  const group = groups.store.room(groupId, threadId)
  const messages = collectRemoteAnswers(
    groups,
    groups.store.roomMessages(groupId, threadId, 40, beforeSequence)
  )
  settleDeadGroupMailTurns(groups, messages)
  const page = presentPageAnswers(messages).map(presentBotGroupPageMessage)
  let start = page.length
  for (let bytes = 0; start > 0; start -= 1) {
    bytes += Buffer.byteLength(JSON.stringify(page[start - 1])) + 1
    if (bytes > BOT_GROUP_PAGE_BUDGET && start < page.length) {
      break
    }
  }
  return {
    group,
    messages: page.slice(start),
    hasEarlier:
      start > 0 ||
      (messages.length > 0 &&
        groups.store.roomMessages(groupId, threadId, 1, messages[0].sequence).length > 0)
  }
}
