// Resolves a top-level Feishu/Lark reply's quoted parent into fenced context and admitted attachments.
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { formatInboundPromptWithAttachments } from '../external-conversations/connector-inbound-attachments'
import { quotedAuthorAccess } from '../local-connectors/sender-role'
import { isOwnLarkMessage } from './lark-action-context'
import type { LarkBridgeDeps } from './lark-bridge-types'
import {
  canIncludeLarkMessageAttachments,
  hasLarkMessageAttachments,
  prepareLarkInboundMessage
} from './lark-attachments'
import {
  expandLarkMergeForward,
  readLarkFetchedMessage,
  type LarkInboundExpandInput,
  type LarkPreparedInbound
} from './lark-merge-forward'
import { larkConversationExternalId } from './lark-message-text'
import type { LarkListedMessage } from './lark-rest-client'
import { larkTopicHasChat } from './lark-topic-turn'

const QUOTED_PARENT_TIMEOUT_MS = 5_000
const UNREADABLE_NOTE = "Couldn't read the quoted message."
const SKIPPED_ATTACHMENTS_NOTE =
  'Skipped attachments from the quoted message (only attachments from allowed senders are included).'

async function resolveLarkQuotedParent(input: LarkInboundExpandInput, parentId: string) {
  const { client, routed } = input
  let items: LarkListedMessage[]
  try {
    items = await client.getMessage(parentId, {
      maxRateLimitRetries: 0,
      timeoutMs: QUOTED_PARENT_TIMEOUT_MS
    })
  } catch (error) {
    console.warn('[lark-bridge] quoted parent fetch failed', parentId, error)
    return { note: UNREADABLE_NOTE, attachments: [] }
  }

  const parent = items.find((m) => m.messageId === parentId) ?? items[0]
  if (!parent || parent.deleted || (parent.chatId && parent.chatId !== routed.event.chatId)) {
    return { note: UNREADABLE_NOTE, attachments: [] }
  }

  const { senderName, text, attachments } = await readLarkFetchedMessage(input, items, parent)
  const { app, bot, event } = routed
  const own = isOwnLarkMessage(parent, app.appId, app.botOpenId)
  const access = own
    ? {}
    : quotedAuthorAccess(bot, 'lark', app.appId, app.ownerOpenId, event.chatId, {
        id: parent.senderId,
        fromBot: parent.senderType !== 'user'
      })
  const extraContext: ConnectorContextItem[] = [
    { kind: 'quoted', ...(senderName ? { name: senderName } : {}), ...access, text }
  ]
  if (
    attachments.length > 0 &&
    !canIncludeLarkMessageAttachments(parent, {
      bot: routed.bot,
      appId: routed.app.appId,
      ownerOpenId: routed.app.ownerOpenId,
      chatId: routed.event.chatId,
      isGroup: routed.isGroup,
      requesterOpenId: routed.event.senderOpenId
    })
  ) {
    // In a group a follow-up quotes the assistant, whose own file needs no warning.
    const note = own && routed.isGroup ? undefined : SKIPPED_ATTACHMENTS_NOTE
    return { extraContext, note, attachments: [] }
  }
  return { extraContext, attachments }
}

export async function prepareLarkDispatchInput(
  input: LarkInboundExpandInput & Pick<LarkBridgeDeps, 'seam' | 'host'>
): Promise<LarkPreparedInbound | null> {
  const { client, routed, ensureChat } = input
  const { event, text, bot } = routed
  if (event.msgType === 'merge_forward') {
    return expandLarkMergeForward(input)
  }
  // Every follow-up in a group's stream quotes, so it always says which message is meant.
  let parentId = event.threadId ? undefined : event.parentId
  // A topic in a direct message sits under a message of the main chat, which the topic's new chat hasn't seen.
  if (event.threadId && !routed.isGroup) {
    const topicId = larkConversationExternalId(event.appId, event.threadId)
    const seam = input.seam()
    const known = seam && (await larkTopicHasChat(seam, input.host(), topicId, routed))
    parentId = known ? undefined : event.rootId
  }
  const quoted = parentId ? await resolveLarkQuotedParent(input, parentId) : null
  const {
    text: preparedText,
    images,
    extraPromptLines
  } = await prepareLarkInboundMessage({
    client,
    event,
    text,
    agent: bot.agent,
    ensureChat,
    extraAttachments: quoted?.attachments,
    extraNotice: quoted?.note
  })
  if (hasLarkMessageAttachments(event.msgType, event.content) && !preparedText) {
    return null
  }
  const extraContext =
    quoted?.extraContext && extraPromptLines.length > 0
      ? quoted.extraContext.map((item) =>
          item.kind === 'quoted'
            ? { ...item, text: formatInboundPromptWithAttachments([item.text], extraPromptLines) }
            : item
        )
      : quoted?.extraContext
  return { text: preparedText, images, extraContext, extraNote: quoted?.note }
}
