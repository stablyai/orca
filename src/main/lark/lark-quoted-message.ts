// Resolves a top-level Feishu/Lark reply's quoted parent into fenced context and admitted attachments.
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { formatInboundPromptWithAttachments } from '../external-conversations/connector-inbound-attachments'
import { localGroupAllowed, localSenderRole } from '../local-connectors/admission'
import { hasLarkMessageAttachments, prepareLarkInboundMessage } from './lark-attachments'
import {
  expandLarkMergeForward,
  extractLarkFetchedMessage,
  type LarkInboundExpandInput,
  type LarkPreparedInbound
} from './lark-merge-forward'
import type { LarkListedMessage } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'

const QUOTED_PARENT_TIMEOUT_MS = 5_000
const UNREADABLE_NOTE = "Couldn't read the quoted message."
const SKIPPED_ATTACHMENTS_NOTE =
  'Skipped attachments from the quoted message (only attachments from allowed senders are included).'

function canIncludeQuotedAttachments(
  parent: LarkListedMessage,
  routed: LarkRoutedMessage
): boolean {
  const { app, bot, event, isGroup } = routed
  if (parent.senderType !== 'user' || !parent.senderId) {
    return false
  }
  return isGroup
    ? localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, parent.senderId) !== null ||
        localGroupAllowed(bot, 'lark', app.appId, event.chatId)
    : parent.senderId === event.senderOpenId
}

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

  const { senderName, text, attachments } = extractLarkFetchedMessage(input, items, parent)
  const extraContext: ConnectorContextItem[] = [
    { kind: 'quoted', ...(senderName ? { name: senderName } : {}), text }
  ]
  if (attachments.length > 0 && !canIncludeQuotedAttachments(parent, routed)) {
    return { extraContext, note: SKIPPED_ATTACHMENTS_NOTE, attachments: [] }
  }
  return { extraContext, attachments }
}

export async function prepareLarkDispatchInput(
  input: LarkInboundExpandInput
): Promise<LarkPreparedInbound | null> {
  const { client, routed, ensureChat } = input
  const { event, text, bot } = routed
  if (event.msgType === 'merge_forward') {
    return expandLarkMergeForward(input)
  }
  const quoted =
    event.parentId && !event.threadId && !routed.existingThreadId
      ? await resolveLarkQuotedParent(input, event.parentId)
      : null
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
