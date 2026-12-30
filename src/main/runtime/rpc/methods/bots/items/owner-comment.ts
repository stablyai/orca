import type { z } from 'zod'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '#shared/agent-session/agent-session-attachments'
import { botItemEventId, parseBotItemEventId } from '#shared/bots/items/bot-items'
import { BotItemsOwnerComment } from '#shared/rpc-contract/bots-items-params'
import { admitBotItemCommentAttachments } from '../../../../../bots/items/bot-item-comment-attachments'
import { rememberAdmittedCommentClaim } from '../../../../../bots/items/bot-item-comment-admitted-claims'
import type { BotItemOwnerActor } from '../../../../../bots/items/bot-items-input'
import type { BotItemsRemote } from '../../../../../bots/items/bot-items-ops'
import type { BotItemRecord } from '../../../../../bots/items/bot-items-schema'
import { botMailSession } from '../../../../../bots/chats/bot-mail-chat'
import {
  getAgentSessionAttachmentClaimer,
  getAgentSessionAttachmentStore
} from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { defineMethod, type RpcContext } from '../../../core'
import { SHARE_BY_BOT } from '#shared/bots/sharing/bot-share-rpc-methods'
import { assertItemsOfBot, ownerActor } from './owner-person'
import { resolveItem } from './write-support'
import { markDelegatedQuestionAnsweredByOwner } from '../../orchestration/messaging/bot-delegated-question-lifecycle'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

export const BOT_ITEM_OWNER_COMMENT_METHOD = defineMethod({
  name: 'bots.items.owner.comment',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: BotItemsOwnerComment,
  handler: async (params, context) => {
    const actor = ownerActor(context)
    const { botItems } = context.runtime.parts.bots
    const store = botItems.store()
    const item = await resolveItem(store, params.item)
    assertItemsOfBot(params.botId, [item])
    const eventId = await postOwnerComment(store, item, params, context, actor)
    if (eventId !== null && item.status === 'needs_you') {
      const after = await store.get(item.uid)
      if (after && after.status !== 'needs_you') {
        markDelegatedQuestionAnsweredByOwner(context.runtime, item.uid, params.text)
      }
    }
    botItems.changed([item])
    // The comment is stored and its mail owed: the reply never waits on the chat taking it.
    void botItems
      .sendOwedMail()
      .catch((error: unknown) => console.warn('[bots] items: mailing a comment failed', error))
    return { eventId: eventId === null ? null : botItemEventId(eventId) }
  }
})

async function postOwnerComment(
  store: BotItemsRemote,
  item: BotItemRecord,
  params: z.output<typeof BotItemsOwnerComment>,
  { runtime, caller }: RpcContext,
  actor: BotItemOwnerActor
): Promise<number | null> {
  const hasAttachments =
    params.images?.length || params.text.includes(AGENT_SESSION_ATTACHMENTS_DIR_NAME)
  const requestId = params.requestId
  const posted = () => (requestId ? store.ownerCommentByRequest(item.uid, requestId) : null)
  // A reply may have committed before the response was lost. Its uploads need not still exist.
  const replay = hasAttachments ? await posted() : null
  if (replay !== null) {
    return replay
  }
  if (hasAttachments) {
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  }
  const attached = await admitBotItemCommentAttachments(
    {
      store: getAgentSessionAttachmentStore(),
      local: caller?.kind === 'desktop',
      claim: getAgentSessionAttachmentClaimer(),
      chat: async () => {
        const bot = runtime.parts.bots.records.list().find((entry) => entry.id === item.ownerBotId)
        return bot
          ? { sessionId: await botMailSession(runtime, bot, item.chatId), title: null }
          : null
      }
    },
    params.text,
    params.images ?? []
  ).catch(async (error: unknown) => {
    // A concurrent retry can have committed while admission was in flight.
    const prior = await posted()
    if (prior === null) {
      throw error
    }
    return prior
  })
  if (typeof attached === 'number') {
    return attached
  }
  const outcome = await store.ownerComment(
    item.uid,
    attached.text,
    actor,
    attached.images,
    undefined,
    requestId,
    params.questionId === undefined ? undefined : (parseBotItemEventId(params.questionId) ?? -1),
    params.plain === true,
    params.skills,
    params.skipped
  )
  if (attached.claimed && outcome.eventId !== null) {
    rememberAdmittedCommentClaim(store, outcome.eventId, attached.claimed)
  }
  return outcome.eventId
}
