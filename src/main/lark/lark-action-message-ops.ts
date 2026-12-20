// Message mutation handlers (react, edit, delete) for Feishu / Lark local chat actions.
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '../../shared/connector-action-contract'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { buildAnswerCard, LARK_CARD_MAX_BYTES, serializedCardByteLength } from './lark-cards'
import { normalizeLarkEmoji } from './lark-emoji'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import { recordLarkSentReply } from './lark-topic-history'
import {
  getLarkMessage,
  isOwnLarkMessage,
  listLarkReactions,
  resolveBotLarkClient,
  updateLarkMessage,
  type LarkActionHost
} from './lark-action-context'
import {
  formatLarkMessageRef,
  mapLarkActionError,
  normalizeLarkCardMentions,
  type ParsedLarkRef
} from './lark-action-refs'

type OwnMessageDest = Extract<ParsedLarkRef, { kind: 'message' }>

async function resolveOwnMessage(
  host: LarkActionHost,
  dest: ParsedLarkRef,
  context: LocalActionContext,
  verb: 'edit' | 'delete'
): Promise<
  | { client: LarkRestClient; dest: OwnMessageDest; existing: LarkListedMessage }
  | { refusal: Extract<ConnectorActionResponse, { ok: false }> }
> {
  const nothing = verb === 'edit' ? 'Nothing changed.' : 'Nothing deleted.'
  if (dest.kind !== 'message') {
    return {
      refusal: {
        ok: false,
        refusal: 'invalid_args',
        message: `Pass a Feishu / Lark message ref to ${verb}. ${nothing}`
      }
    }
  }
  const resolved = await resolveBotLarkClient(host, context.bot, dest.appId)
  if ('error' in resolved) {
    return { refusal: { ok: false, refusal: 'not_connected', message: resolved.error } }
  }
  const existing = await getLarkMessage(resolved.client, dest.messageId)
  if (!existing || existing.deleted) {
    return {
      refusal: {
        ok: false,
        refusal: 'not_found',
        message:
          verb === 'edit'
            ? "That Feishu / Lark message is gone or can't be accessed. Nothing changed."
            : "That Feishu / Lark message is already gone or can't be accessed."
      }
    }
  }
  if (!isOwnLarkMessage(existing, dest.appId, resolved.botOpenId)) {
    return {
      refusal: {
        ok: false,
        refusal: 'not_own',
        message: `That message isn't this bot's own; Feishu / Lark only lets a bot ${verb} its own messages. ${nothing}`
      }
    }
  }
  return { client: resolved.client, dest, existing }
}

export async function handleLarkReact(
  host: LarkActionHost,
  dest: ParsedLarkRef,
  args: ConnectorActionArgs,
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  if (dest.kind !== 'message') {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: 'Pass a Feishu / Lark message ref to react to.'
    }
  }
  const emojiType = args.emoji ? normalizeLarkEmoji(args.emoji) : null
  if (!emojiType) {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: 'Pass a valid emoji or Feishu reaction name (e.g. 👍, :thumbsup:, or THUMBSUP).'
    }
  }
  const resolved = await resolveBotLarkClient(host, context.bot, dest.appId)
  if ('error' in resolved) {
    return { ok: false, refusal: 'not_connected', message: resolved.error }
  }
  const { client, botOpenId } = resolved
  const targetRef = formatLarkMessageRef(dest.appId, dest.chatId, dest.messageId, dest.threadId)
  try {
    if (args.remove) {
      const reactions = await listLarkReactions(client, dest.messageId, emojiType)
      const own = reactions.find(
        (r) =>
          r.emojiType === emojiType &&
          (!r.operatorType || r.operatorType === 'app') &&
          (r.operatorId === dest.appId || (Boolean(botOpenId) && r.operatorId === botOpenId))
      )
      if (own) {
        await client.deleteReaction(dest.messageId, own.reactionId)
      }
      return { ok: true, result: { target: { ref: targetRef, label: emojiType } } }
    }
    await client.addReaction(dest.messageId, emojiType)
    return { ok: true, result: { target: { ref: targetRef, label: emojiType } } }
  } catch (error) {
    return mapLarkActionError(error, { verb: 'react' })
  }
}

export async function handleLarkEdit(
  host: LarkActionHost,
  dest: ParsedLarkRef,
  args: ConnectorActionArgs,
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  const rawText = args.text?.trim()
  if (!rawText) {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: 'Pass replacement text to edit. Nothing changed.'
    }
  }
  try {
    const owned = await resolveOwnMessage(host, dest, context, 'edit')
    if ('refusal' in owned) {
      return owned.refusal
    }
    const { client, existing } = owned
    const text = normalizeLarkCardMentions(rawText)
    if (existing.msgType === 'interactive') {
      const card = buildAnswerCard({ markdown: text })
      if (serializedCardByteLength(card) > LARK_CARD_MAX_BYTES) {
        return {
          ok: false,
          refusal: 'too_large',
          message: 'Edited text exceeds Feishu / Lark’s 24 KB card limit. Nothing changed.'
        }
      }
      await client.patchCardMessage(owned.dest.messageId, card)
    } else if (existing.msgType === 'text') {
      await updateLarkMessage(client, owned.dest.messageId, 'text', { text: rawText })
    } else {
      return {
        ok: false,
        refusal: 'unsupported',
        message: `Feishu / Lark doesn't support editing ${existing.msgType} messages. Nothing changed.`
      }
    }
    recordLarkSentReply(owned.dest.messageId, text)
    return {
      ok: true,
      result: {
        target: {
          ref: formatLarkMessageRef(
            owned.dest.appId,
            owned.dest.chatId,
            owned.dest.messageId,
            owned.dest.threadId
          ),
          label: 'edited'
        }
      }
    }
  } catch (error) {
    return mapLarkActionError(error, { verb: 'edit', isWrite: true })
  }
}

export async function handleLarkDelete(
  host: LarkActionHost,
  dest: ParsedLarkRef,
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  try {
    const owned = await resolveOwnMessage(host, dest, context, 'delete')
    if ('refusal' in owned) {
      return owned.refusal
    }
    await owned.client.deleteMessage(owned.dest.messageId)
    return {
      ok: true,
      result: {
        target: {
          ref: formatLarkMessageRef(
            owned.dest.appId,
            owned.dest.chatId,
            owned.dest.messageId,
            owned.dest.threadId
          ),
          label: 'deleted'
        }
      }
    }
  } catch (error) {
    return mapLarkActionError(error, { verb: 'delete', isWrite: true })
  }
}
