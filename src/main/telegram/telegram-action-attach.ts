// Attach handler for `orca telegram attach`: an optional comment as a post, then the file under the same ref.
import { basename } from 'node:path'
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '#shared/connector-action-contract'
import { botSentFilesText } from '#shared/bots/connectors/bot-sent-files'
import {
  abortedLocalAction,
  USE_REPLY_REFUSAL,
  type LocalActionContext
} from '../local-connectors/chat-actions'
import { outboundFileRefusal, prepareLocalOutboundFile } from '../local-connectors/outbound-files'
import {
  isTelegramWakingTarget,
  sendTelegramActionPost,
  telegramActionPosted,
  type PostableTelegramRef
} from './telegram-action-refs'
import { sendTelegramFile } from './telegram-outbound-files'

export async function sendTelegramActionAttach(
  stateStore: Parameters<typeof sendTelegramActionPost>[0],
  entry: Parameters<typeof sendTelegramActionPost>[1] & { connected: () => boolean },
  dest: PostableTelegramRef,
  args: ConnectorActionArgs,
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  if (isTelegramWakingTarget(stateStore, dest, context.wakingTarget)) {
    return { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
  }
  const path = args.filePath
  if (!path) {
    const message = 'Pass --file <path> to attach. Nothing sent.'
    return { ok: false, refusal: 'invalid_args', message }
  }
  const name = args.upload?.name ?? basename(path)
  const prepared = await prepareLocalOutboundFile('telegram', { path, name })
  if (!prepared.ok) {
    return { ...prepared, message: `${prepared.message} Nothing sent.` }
  }
  const stopped = (nothing: string): Extract<ConnectorActionResponse, { ok: false }> | null =>
    abortedLocalAction(context.signal, nothing) ??
    (entry.connected()
      ? null
      : {
          ok: false,
          refusal: 'not_connected',
          message: `This bot's Telegram connection changed. ${nothing}`
        })
  const before = stopped('Nothing sent.')
  if (before) {
    return before
  }
  const { item } = prepared
  const comment = Boolean(args.text?.trim())
  if (comment) {
    const posted = await sendTelegramActionPost(stateStore, entry, dest, args, context)
    if (!posted.ok) {
      return posted.refusal === 'post_uncertain'
        ? { ...posted, message: `${posted.message} ${item.name} was not sent.` }
        : posted
    }
  }
  const sent = await sendTelegramFile(
    entry.client,
    {
      chatId: dest.chatId,
      ...(dest.kind === 'message'
        ? { messageThreadId: dest.threadId, replyToMessageId: dest.messageId, explicitReply: true }
        : {})
    },
    item,
    () => stopped('') !== null
  )
  if ('failed' in sent) {
    const nothing = comment ? `The text was posted; ${item.name} was not.` : 'Nothing sent.'
    const halted = sent.failed === 'unreachable' ? stopped(nothing) : null
    if (halted) {
      return halted
    }
    const text = comment ? 'posted' : 'none'
    throw outboundFileRefusal('Telegram', item.name, sent.failed, text, [], sent.failedDetail)
  }
  const { chatId } = sent.place
  // A group that moved numbers its messages anew, so the old reply chain is not there.
  const at: PostableTelegramRef =
    chatId === dest.chatId ? dest : { kind: 'chat', telegramBotId: dest.telegramBotId, chatId }
  // Its comment is noted already, as the post it went out as.
  const words = {
    botId: context.bot.id,
    text: botSentFilesText([item]),
    at: Date.now(),
    from: context.sessionId
  }
  return telegramActionPosted(stateStore, entry, at, sent.message, comment ? undefined : words)
}
