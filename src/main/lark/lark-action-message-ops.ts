// Message mutation handlers (react, edit, delete) for Feishu / Lark local chat actions.
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '../../shared/connector-action-contract'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { buildAnswerCard, LARK_CARD_MAX_BYTES, serializedCardByteLength } from './lark-cards'
import { normalizeLarkEmoji } from './lark-emoji'
import { recordLarkSentReply } from './lark-topic-history'
import {
  getLarkMessage,
  isOwnLarkMessage,
  listLarkReactions,
  resolveBotLarkClient,
  updateLarkMessage,
  type LarkActionHost
} from './lark-action-context'
import { formatLarkMessageRef, mapLarkActionError, type ParsedLarkRef } from './lark-action-refs'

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
  const resolved = resolveBotLarkClient(host, context.bot, dest.appId)
  if ('error' in resolved) {
    return { ok: false, refusal: 'not_connected', message: resolved.error }
  }
  const { client } = resolved
  const states = await host.listAppStates(context.bot.id).catch(() => [])
  const botOpenId = states.find((s) => s.appId === dest.appId)?.botOpenId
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
  if (dest.kind !== 'message') {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: 'Pass a Feishu / Lark message ref to edit. Nothing changed.'
    }
  }
  const text = args.text?.trim()
  if (!text) {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: 'Pass replacement text to edit. Nothing changed.'
    }
  }
  const resolved = resolveBotLarkClient(host, context.bot, dest.appId)
  if ('error' in resolved) {
    return { ok: false, refusal: 'not_connected', message: resolved.error }
  }
  const { client } = resolved
  const states = await host.listAppStates(context.bot.id).catch(() => [])
  const botOpenId = states.find((s) => s.appId === dest.appId)?.botOpenId
  try {
    const existing = await getLarkMessage(client, dest.messageId)
    if (!existing || existing.deleted) {
      return {
        ok: false,
        refusal: 'not_found',
        message: "That Feishu / Lark message is gone or can't be accessed. Nothing changed."
      }
    }
    if (!isOwnLarkMessage(existing, dest.appId, botOpenId)) {
      return {
        ok: false,
        refusal: 'not_own',
        message:
          "That message isn't this bot's own; Feishu / Lark only lets a bot edit its own messages. Nothing changed."
      }
    }
    if (existing.msgType === 'interactive') {
      const card = buildAnswerCard({ markdown: text })
      if (serializedCardByteLength(card) > LARK_CARD_MAX_BYTES) {
        return {
          ok: false,
          refusal: 'too_large',
          message: 'Edited text exceeds Feishu / Lark’s 24 KB card limit. Nothing changed.'
        }
      }
      await client.patchCardMessage(dest.messageId, card)
    } else if (existing.msgType === 'text') {
      await updateLarkMessage(client, dest.messageId, 'text', { text })
    } else {
      return {
        ok: false,
        refusal: 'unsupported',
        message: `Feishu / Lark doesn't support editing ${existing.msgType} messages. Nothing changed.`
      }
    }
    recordLarkSentReply(dest.messageId, text)
    return {
      ok: true,
      result: {
        target: {
          ref: formatLarkMessageRef(dest.appId, dest.chatId, dest.messageId, dest.threadId),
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
  if (dest.kind !== 'message') {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: 'Pass a Feishu / Lark message ref to delete. Nothing deleted.'
    }
  }
  const resolved = resolveBotLarkClient(host, context.bot, dest.appId)
  if ('error' in resolved) {
    return { ok: false, refusal: 'not_connected', message: resolved.error }
  }
  const { client } = resolved
  const states = await host.listAppStates(context.bot.id).catch(() => [])
  const botOpenId = states.find((s) => s.appId === dest.appId)?.botOpenId
  try {
    const existing = await getLarkMessage(client, dest.messageId)
    if (!existing || existing.deleted) {
      return {
        ok: false,
        refusal: 'not_found',
        message: "That Feishu / Lark message is already gone or can't be accessed."
      }
    }
    if (!isOwnLarkMessage(existing, dest.appId, botOpenId)) {
      return {
        ok: false,
        refusal: 'not_own',
        message:
          "That message isn't this bot's own; Feishu / Lark only lets a bot delete its own messages. Nothing deleted."
      }
    }
    await client.deleteMessage(dest.messageId)
    return {
      ok: true,
      result: {
        target: {
          ref: formatLarkMessageRef(dest.appId, dest.chatId, dest.messageId, dest.threadId),
          label: 'deleted'
        }
      }
    }
  } catch (error) {
    return mapLarkActionError(error, { verb: 'delete', isWrite: true })
  }
}
