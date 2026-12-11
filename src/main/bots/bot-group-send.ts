import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import type { z } from 'zod'
import type { BotGroupMessage, BotGroupSend } from '../../shared/bots/bot-group'
import { botGroupAudiencePlan } from '../../shared/bots/bot-group-mentions'
import { cutBotGroupThreadTitle } from '../../shared/bots/bot-group-schema'
import { stripSentImagePromptMarkers } from '../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import {
  getAgentSessionAttachmentClaimer,
  getAgentSessionAttachmentStore
} from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { hasAttachmentStoreReference } from './bot-attachment-images'
import { admitBotGroupMessageAttachments, botGroupMessageSummary } from './bot-group-attachments'
import { deliverTurn } from './bot-group-delivery'
import {
  botGroupDisplayTarget,
  resolveBotGroupDisplayPlacement
} from './bot-group-display-placement'
import { requireGroupBots } from './bot-group-membership'
import { deliverRemoteAsks } from './bot-group-remote'
import { remoteAsksFor } from './bot-group-remote-question'
import { planBotGroupRoute, routeBotGroupMessage } from './bot-group-routing'
import type { BotGroupRuntime } from './bot-group-runtime'
import { reserveGroupTurns } from './bot-group-turn-reservation'

export type SendBotGroupMessageOptions = {
  /** This host's own window sent: local dropped images are copied into the store. */
  local?: boolean
  autoRoute?: boolean
  authenticOwner?: boolean
}

export async function sendBotGroupMessage(
  groups: BotGroupRuntime,
  input: z.infer<typeof BotGroupSend>,
  options: SendBotGroupMessageOptions = {}
): Promise<BotGroupMessage> {
  // The remote questions of a post stored by this call; a replayed send dispatches none.
  let remoteBodies: Map<string, string> | null = null
  let routed = false
  const message = await runKeyedSerializedOperation(groups.queues, input.groupId, async () => {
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
      botGroupDisplayTarget(groups.store, existing, input.displayPlacement)
      routed = groups.routing.get(existing.id) !== undefined
      return existing
    }
    const group = groups.store.room(input.groupId, input.threadId)
    if (group.revision !== input.revision) {
      throw new BotFailureError('groupChangedBeforeSend')
    }
    if (group.members.length === 0) {
      throw new BotFailureError('groupEmptyBeforeSend')
    }
    const source = { id: input.messageId, groupId: input.groupId, threadId: input.threadId }
    botGroupDisplayTarget(groups.store, source, input.displayPlacement)
    const autoRoute =
      options.autoRoute !== false &&
      (group.autoRouting?.topicClassification || group.autoRouting?.recipientSelection)
    if (autoRoute) {
      groups.runtime.bots.assertEnabled()
    }
    const bots = autoRoute
      ? groups.runtime.bots
          .list()
          .filter(
            (bot) =>
              bot.hostId === 'local' && group.members.some((member) => member.botId === bot.id)
          )
      : requireGroupBots(
          groups,
          group.members.map((member) => member.botId)
        )
    const requestedImages = input.images ?? []
    const address = botGroupAudiencePlan(
      stripSentImagePromptMarkers(input.text, requestedImages.length),
      group,
      bots
    )
    if (requestedImages.length > 0 || hasAttachmentStoreReference(input.text)) {
      await groups.runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
    }
    const images = await admitBotGroupMessageAttachments(
      {
        store: getAgentSessionAttachmentStore(),
        local: options.local === true,
        claim: getAgentSessionAttachmentClaimer(),
        memberSessionIds: group.members.map((member) => member.sessionId)
      },
      input.text,
      requestedImages
    )
    const { placement } = resolveBotGroupDisplayPlacement(
      groups.store,
      source,
      input.displayPlacement
    )
    const post: Omit<BotGroupMessage, 'sequence' | 'turns' | 'createdAt'> = {
      id: input.messageId,
      groupId: group.id,
      ...(input.threadId ? { threadId: input.threadId } : {}),
      author: { kind: 'owner' },
      ...(options.authenticOwner ? { ownerInput: { replyTo: input.displayPlacement } } : {}),
      text: input.text,
      ...(images.length > 0 ? { images } : {}),
      ...(placement ? { displayPlacement: placement } : {})
    }
    const { plan, audience } = autoRoute
      ? planBotGroupRoute(groups, group, {
          ...address,
          explicitPlacement: input.displayPlacement !== undefined
        })
      : { audience: address.ids }
    if (plan) {
      routed = true
      const visible = groups.store.append({
        ...post,
        createdAt: Date.now(),
        turns: [],
        routing: {
          operationId: mintAgentSessionOperationId(Date.now()),
          receipt: { stage: 'pending', plan }
        },
        ...(group.remoteMembers?.length ? { remoteAsks: [] } : {})
      })
      publishPost(groups, visible)
      return visible
    }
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
      { ...post, images },
      groups.store.get(group.id).name
    )
    const stored = groups.store.append(
      {
        ...post,
        createdAt: Date.now(),
        turns,
        ...(remote ? { remoteAsks: remote.asks } : {})
      },
      contexts
    )
    publishPost(groups, stored)
    remoteBodies = remote?.bodies ?? null
    return stored
  })
  if (routed) {
    groups.changed(message.groupId)
    routeBotGroupMessage(groups, message.id)
    return message
  }
  // Marks its asks in flight before any reader can see the post.
  void deliverRemoteAsks(groups, message, remoteBodies)
  groups.changed(message.groupId)
  for (const turn of message.turns) {
    void deliverTurn(groups, message, turn)
  }
  return message
}

function publishPost(groups: BotGroupRuntime, post: BotGroupMessage): void {
  groups.store.setLatest(
    post.groupId,
    { authorName: null, text: botGroupMessageSummary(post), at: post.createdAt },
    { post: post.sequence }
  )
  if (post.threadId) {
    titleThread(groups, post.threadId, post)
  }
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
