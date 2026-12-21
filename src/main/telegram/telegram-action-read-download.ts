// On-demand file download handler for `orca telegram read <messageRef> --download <fileId>`.
import { botTelegramBots } from '../../shared/bot-types'
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '../../shared/connector-action-contract'
import { classifyDownloadedAttachment } from '../external-conversations/connector-inbound-attachments'
import { canIncludeLocalGroupAttachments } from '../local-connectors/admission'
import { abortedLocalAction, type LocalActionContext } from '../local-connectors/chat-actions'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { parseTelegramRef, type TelegramActionHost } from './telegram-action-refs'
import { TelegramApiError } from './telegram-api-types'
import { TELEGRAM_MAX_INBOUND_FILE_BYTES } from './telegram-bot-api'
import { downloadTelegramFile, mapTelegramDownloadError } from './telegram-media'

const refuse = (refusal: string, message: string): ConnectorActionResponse => ({
  ok: false,
  refusal,
  message
})
const GONE =
  'That Telegram file is no longer in memory (Orca restarted or newer messages pushed it out). Ask the sender to send it again.'
const TOO_LARGE = 'That Telegram file is over the 20 MB download limit.'

function mapReadError(error: unknown): ConnectorActionResponse {
  if (error instanceof TelegramApiError) {
    if (error.kind === 'rate_limit') {
      const wait = error.retryAfterSec ? ` Try again in ${error.retryAfterSec}s.` : ''
      return refuse('rate_limited', `Telegram rate-limited this download.${wait}`)
    }
    if (error.kind === 'unauthorized') {
      return refuse(
        'no_permission',
        "Telegram rejected this bot's token. Ask your owner to reconnect it under Connectors → Telegram."
      )
    }
  }
  const { kind } = mapTelegramDownloadError(error)
  return kind === 'too_large'
    ? refuse('too_large', TOO_LARGE)
    : kind === 'permission'
      ? refuse('no_permission', "Telegram rejected this bot's file download request.")
      : refuse('failed', "Couldn't download that Telegram file; ask the sender to send it again.")
}

export async function handleTelegramRead(
  host: TelegramActionHost,
  rawRef: string | undefined,
  args: ConnectorActionArgs,
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  if (!args.download) {
    return refuse(
      'unsupported',
      'Telegram has no chat history. Pass `--download <file id>` with a message ref from earlier context.'
    )
  }
  const dest = rawRef ? parseTelegramRef(rawRef) : null
  if (!dest || dest.kind !== 'message') {
    return refuse('invalid_args', 'Pass a Telegram message ref from earlier context to --download.')
  }
  const { telegramBotId: botId, chatId, threadId, messageId } = dest
  if (!botTelegramBots(context.bot).some((tb) => tb.telegramBotId === botId)) {
    return refuse('not_connected', "That Telegram bot isn't connected to this bot.")
  }
  const cred = host.getCredential(botId)
  const client = host.getClient(botId)
  if (!cred || !client || cred.botId !== context.bot.id) {
    return refuse(
      'not_connected',
      "This bot's Telegram connection isn't ready right now. Check Connectors → Telegram."
    )
  }
  const found = host.recentContext.findMessage(botId, chatId, threadId, messageId)
  if (!found) {
    return refuse('not_found', GONE)
  }
  const { message, authChatIds } = found
  const canDownload = (id: number) =>
    canIncludeLocalGroupAttachments(
      context.bot,
      'telegram',
      botId,
      cred.ownerUserId,
      String(id),
      message.senderId
    )
  if (!authChatIds.some(canDownload)) {
    return refuse(
      'not_allowed',
      'Only files from senders allowed to ask this bot can be downloaded.'
    )
  }
  const item = message.attachments?.find((a) => a.id === args.download)
  if (!item) {
    return refuse('not_found', GONE)
  }
  const limit = TELEGRAM_MAX_INBOUND_FILE_BYTES
  if (item.sizeBytes !== undefined && item.sizeBytes > limit) {
    return refuse('too_large', TOO_LARGE)
  }
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    return refuse('unavailable', "Orca's attachment store isn't ready; couldn't save that file.")
  }
  let bytes: Buffer
  try {
    bytes = await downloadTelegramFile(client, item.key, limit, context.signal)
  } catch (error) {
    return abortedLocalAction(context.signal, 'Nothing downloaded.') ?? mapReadError(error)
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
  const postAborted = abortedLocalAction(context.signal, 'The file was already saved.')
  if (postAborted) {
    return postAborted
  }
  return {
    ok: true,
    result: {
      download: { id: item.id, name, ...(type ? { type } : {}), size: bytes.byteLength, filePath }
    }
  }
}
