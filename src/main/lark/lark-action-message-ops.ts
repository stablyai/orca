// Message mutation handlers (react, pin, edit, delete) for Feishu / Lark local chat actions.
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '#shared/connector-action-contract'
import { larkAppOfKey } from '#shared/connector-bot-lark-contract'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { buildAnswerCard, cardFits } from './lark-cards'
import { normalizeLarkEmoji } from './lark-emoji'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import { recordLarkSentReply } from './lark-topic-history'
import {
  abortedLarkAction,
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
  NO_SUCH_LARK_REACTION,
  type ParsedLarkRef
} from './lark-action-refs'
import { larkMentionText } from './lark-mentions'
import { sendTaggedLarkCard } from './lark-tagged-card'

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
    return { ok: false, refusal: 'invalid_args', message: NO_SUCH_LARK_REACTION }
  }
  const resolved = await resolveBotLarkClient(host, context.bot, dest.appId)
  if ('error' in resolved) {
    return { ok: false, refusal: 'not_connected', message: resolved.error }
  }
  const { client, botOpenId } = resolved
  const targetRef = formatLarkMessageRef(dest.appId, dest.chatId, dest.messageId, dest.threadId)
  let writeAttempted = false
  try {
    if (args.remove) {
      const isOwnReaction = (r: {
        emojiType: string
        operatorId: string
        operatorType: string
      }): boolean =>
        r.emojiType === emojiType &&
        (!r.operatorType || r.operatorType === 'app') &&
        (r.operatorId === larkAppOfKey(dest.appId).appId ||
          (Boolean(botOpenId) && r.operatorId === botOpenId))
      const { reactions, complete } = await listLarkReactions(
        client,
        dest.messageId,
        emojiType,
        isOwnReaction
      )
      const own = reactions.find(isOwnReaction)
      if (!own && !complete) {
        return {
          ok: false,
          refusal: 'refused',
          message:
            'Could not scan all reactions on that Feishu / Lark message to confirm removal. Nothing changed.'
        }
      }
      if (own) {
        const aborted = abortedLarkAction(context.signal, 'Nothing changed.')
        if (aborted) {
          return aborted
        }
        writeAttempted = true
        await client.deleteReaction(dest.messageId, own.reactionId)
      }
      return { ok: true, result: { target: { ref: targetRef, label: emojiType } } }
    }
    const aborted = abortedLarkAction(context.signal, 'Nothing changed.')
    if (aborted) {
      return aborted
    }
    writeAttempted = true
    await client.addReaction(dest.messageId, emojiType)
    return { ok: true, result: { target: { ref: targetRef, label: emojiType } } }
  } catch (error) {
    return mapLarkActionError(error, { verb: 'react', isWrite: writeAttempted })
  }
}

export async function handleLarkPin(
  host: LarkActionHost,
  dest: ParsedLarkRef,
  args: ConnectorActionArgs,
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  if (dest.kind !== 'message') {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: 'pin needs a message ref (one `orca lark read` lists).'
    }
  }
  const resolved = await resolveBotLarkClient(host, context.bot, dest.appId)
  if ('error' in resolved) {
    return { ok: false, refusal: 'not_connected', message: resolved.error }
  }
  const aborted = abortedLarkAction(context.signal, 'Nothing changed.')
  if (aborted) {
    return aborted
  }
  const { client } = resolved
  try {
    await (args.remove ? client.unpinMessage(dest.messageId) : client.pinMessage(dest.messageId))
  } catch (error) {
    return mapLarkActionError(error, { verb: 'pin', isWrite: true })
  }
  const ref = formatLarkMessageRef(dest.appId, dest.chatId, dest.messageId, dest.threadId)
  return { ok: true, result: { target: { ref, label: args.remove ? 'unpinned' : 'pinned' } } }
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
  let writeAttempted = false
  try {
    const owned = await resolveOwnMessage(host, dest, context, 'edit')
    if ('refusal' in owned) {
      return owned.refusal
    }
    const { client, existing } = owned
    const place = { chatId: existing.chatId ?? owned.dest.chatId }
    const text = await larkMentionText(client, place, rawText, { tagUnlisted: true })
    const card = await buildAnswerCard(text)
    const aborted = abortedLarkAction(context.signal, 'Nothing changed.')
    if (aborted) {
      return aborted
    }
    let note: string | undefined
    if (existing.msgType === 'interactive') {
      if (!cardFits(card)) {
        return {
          ok: false,
          refusal: 'too_large',
          message: 'Edited text exceeds Feishu / Lark’s card size limit. Nothing changed.'
        }
      }
      writeAttempted = true
      ;({ note } = await sendTaggedLarkCard(
        text,
        card,
        (next) => client.patchCardMessage(owned.dest.messageId, next),
        context.signal
      ))
    } else if (existing.msgType === 'text') {
      writeAttempted = true
      await updateLarkMessage(client, owned.dest.messageId, 'text', { text: text.message })
    } else {
      return {
        ok: false,
        refusal: 'unsupported',
        message: `Feishu / Lark doesn't support editing ${existing.msgType} messages. Nothing changed.`
      }
    }
    recordLarkSentReply(owned.dest.messageId, text.plain)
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
        },
        note
      }
    }
  } catch (error) {
    return mapLarkActionError(error, { verb: 'edit', isWrite: writeAttempted })
  }
}

export async function handleLarkDelete(
  host: LarkActionHost,
  dest: ParsedLarkRef,
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  let writeAttempted = false
  try {
    const owned = await resolveOwnMessage(host, dest, context, 'delete')
    if ('refusal' in owned) {
      return owned.refusal
    }
    const aborted = abortedLarkAction(context.signal, 'Nothing deleted.')
    if (aborted) {
      return aborted
    }
    writeAttempted = true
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
    return mapLarkActionError(error, { verb: 'delete', isWrite: writeAttempted })
  }
}
