// On-demand file download handler for `orca telegram read <messageRef> --download <fileId>`.
import { botTelegramBots } from '#shared/bot-types'
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '#shared/connector-action-contract'
import { classifyDownloadedAttachment } from '../external-conversations/connector-inbound-attachments'
import { quotedAuthorAccess } from '../local-connectors/sender-role'
import { abortedLocalAction, type LocalActionContext } from '../local-connectors/chat-actions'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { readTelegramRef, type TelegramActionHost } from './telegram-action-refs'
import { TELEGRAM_MAX_INBOUND_FILE_BYTES } from './telegram-bot-api'
import { downloadTelegramFile, mapTelegramDownloadError } from './telegram-media'

const refuse = (
  refusal: string,
  message: string
): Extract<ConnectorActionResponse, { ok: false }> => ({
  ok: false,
  refusal,
  message
})
const GONE =
  'That Telegram file is no longer in memory (Orca restarted or newer messages pushed it out). Ask the sender to send it again.'
const TOO_LARGE = 'That Telegram file is over the 20 MB download limit.'

/** The file the ref and id name, once this bot and the file's sender may have it; else the refusal. */
function downloadableFile(
  host: TelegramActionHost | null,
  rawRef: string | undefined,
  args: ConnectorActionArgs,
  context: LocalActionContext
) {
  if (!host) {
    return refuse('not_connected', 'Telegram is not running on this host.')
  }
  if (!args.download) {
    return refuse(
      'unsupported',
      'Telegram has no chat history. Pass `--download <file id>` with a message ref from earlier context.'
    )
  }
  const dest = rawRef ? readTelegramRef(host, rawRef) : null
  if (dest?.kind === 'left') {
    return refuse('not_found', GONE)
  }
  if (!dest || dest.kind !== 'message') {
    return refuse('invalid_args', 'Pass a Telegram message ref from earlier context to --download.')
  }
  const { telegramBotId: botId, chatId, threadId, messageId } = dest
  const cred = botTelegramBots(context.bot).some((tb) => tb.telegramBotId === botId)
    ? host.getCredential(botId)
    : null
  const client = cred && cred.botId === context.bot.id ? host.getClient(botId) : null
  if (!cred || !client) {
    return refuse(
      'not_connected',
      "This bot's Telegram connection isn't ready right now. Check Connectors → Telegram."
    )
  }
  const msg = host.recentContext.findMessage(botId, chatId, threadId, messageId)
  if (!msg) {
    return refuse('not_found', GONE)
  }
  const { noAccess } = quotedAuthorAccess(
    host.stateStore.withGroupsNow(context.bot),
    'telegram',
    botId,
    cred.ownerUserId,
    String(chatId),
    { id: msg.senderId, fromBot: msg.fromBot ?? false }
  )
  if (noAccess) {
    return refuse(
      'not_allowed',
      'Only files from senders allowed to ask this bot can be downloaded.'
    )
  }
  const item = msg.attachments?.find((a) => a.id === args.download)
  if (!item) {
    return refuse('not_found', GONE)
  }
  if (item.sizeBytes !== undefined && item.sizeBytes > TELEGRAM_MAX_INBOUND_FILE_BYTES) {
    return refuse('too_large', TOO_LARGE)
  }
  return { ok: true as const, client, item }
}

export async function handleTelegramRead(
  host: TelegramActionHost | null,
  rawRef: string | undefined,
  args: ConnectorActionArgs,
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  const file = downloadableFile(host, rawRef, args, context)
  if (!file.ok) {
    return file
  }
  const { client, item } = file
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    return refuse('unavailable', "Orca's attachment store isn't ready; couldn't save that file.")
  }
  let bytes: Buffer
  try {
    bytes = await downloadTelegramFile(
      client,
      item.key,
      TELEGRAM_MAX_INBOUND_FILE_BYTES,
      context.signal
    )
  } catch (error) {
    return (
      abortedLocalAction(context.signal, 'Nothing downloaded.') ??
      (mapTelegramDownloadError(error).kind === 'too_large'
        ? refuse('too_large', TOO_LARGE)
        : refuse(
            'failed',
            "Couldn't download that Telegram file; ask the sender to send it again."
          ))
    )
  }
  if (bytes.byteLength === 0) {
    return refuse('failed', 'That Telegram file is empty.')
  }
  const aborted = abortedLocalAction(context.signal, 'Nothing downloaded.')
  if (aborted) {
    return aborted
  }
  const { fileName: name, mimeType: type } = classifyDownloadedAttachment(item, bytes)
  const filePath = await store.storeFile(name, bytes)
  return {
    ok: true,
    result: {
      download: { id: item.id, name, ...(type ? { type } : {}), size: bytes.byteLength, filePath }
    }
  }
}
