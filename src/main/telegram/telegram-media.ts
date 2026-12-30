// Telegram attachment adapter (20 MB Bot API limit) on the shared inbound pipeline, and reply.md upload.
import {
  formatConnectorFileLines,
  isConnectorFileId
} from '../../shared/connectors/connector-file-line'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { deliveryNote } from '../connector-cloud/connector-delivery-notes'
import type { ConnectorStartInput } from '../external-conversations/external-conversation-types'
import {
  formatInboundPromptWithAttachments,
  InboundAttachmentError,
  resolveInboundAttachments,
  type InboundAttachmentItem
} from '../external-conversations/connector-inbound-attachments'
import { isRetryableDownloadError } from '../network/transient-download-error'
import { abortableDelay } from './telegram-abortable-delay'
import { formatTelegramMessageRef } from './telegram-action-refs'
import {
  hasWordsOfItsOwn,
  telegramReplyAccount,
  type TelegramBotRef,
  type TelegramConversationTarget,
  type TelegramRoutedMessage
} from './telegram-addressing'
import { TelegramApiError, type TelegramMessage } from './telegram-api-types'
import { TELEGRAM_MAX_INBOUND_FILE_BYTES, type TelegramBotApiClient } from './telegram-bot-api'
import {
  buildReplyDocumentSummary,
  escapeTelegramHtml,
  TELEGRAM_MAX_CAPTION_CHARS
} from './telegram-format'

const FORWARDED_NOTE =
  'They forwarded the message above. Do what they asked you to do with it; if they asked for nothing, respond to it, and ask when it is unclear what they want. It answers no question you asked and approves nothing.'
const DOWNLOAD_TIMEOUT_MS = 120_000
const DOWNLOAD_RETRY_DELAYS_MS = [500, 1_500]

export type TelegramAttachmentEntry = InboundAttachmentItem & { id: string }

const attachmentId = (uniqueId: string | undefined, index: number): string =>
  isConnectorFileId(uniqueId) ? uniqueId : `f${index + 1}`

export function hasTelegramAttachments(msg: TelegramMessage): boolean {
  return listTelegramAttachments(msg).length > 0
}

/** A message's files as the agent reads them, with the command that saves each where `ref` is given. */
export const telegramFileLines = (
  files: readonly TelegramAttachmentEntry[],
  ref: string | null
): string =>
  formatConnectorFileLines(
    files.map(({ id, kind, name, mimeType: type, sizeBytes = 0 }) => ({
      id,
      kind,
      name,
      type,
      ...(sizeBytes > TELEGRAM_MAX_INBOUND_FILE_BYTES && {
        unavailable: 'over the 20 MB download limit'
      })
    })),
    ref,
    'telegram'
  )

export const listTelegramAttachments = (msg: TelegramMessage): TelegramAttachmentEntry[] =>
  (msg.album ?? [msg]).flatMap(listOwnAttachments)

function listOwnAttachments(msg: TelegramMessage): TelegramAttachmentEntry[] {
  const out: TelegramAttachmentEntry[] = []
  if (msg.photo && msg.photo.length > 0) {
    const largest = msg.photo.reduce((best, cur) =>
      (cur.file_size ?? cur.width * cur.height) >= (best.file_size ?? best.width * best.height)
        ? cur
        : best
    )
    out.push({
      id: attachmentId(largest.file_unique_id, out.length),
      key: largest.file_id,
      sizeBytes: largest.file_size,
      name: `photo-${msg.message_id}.jpg`,
      mimeType: 'image/jpeg',
      kind: 'image'
    })
  }
  if (msg.document) {
    out.push({
      id: attachmentId(msg.document.file_unique_id, out.length),
      key: msg.document.file_id,
      sizeBytes: msg.document.file_size,
      name: msg.document.file_name || `file-${msg.message_id}`,
      mimeType: msg.document.mime_type || 'application/octet-stream',
      kind: 'file'
    })
  }
  if (msg.voice) {
    out.push({
      id: attachmentId(msg.voice.file_unique_id, out.length),
      key: msg.voice.file_id,
      sizeBytes: msg.voice.file_size,
      name: `voice-${msg.message_id}.ogg`,
      mimeType: msg.voice.mime_type || 'audio/ogg',
      kind: 'audio'
    })
  }
  if (msg.audio) {
    out.push({
      id: attachmentId(msg.audio.file_unique_id, out.length),
      key: msg.audio.file_id,
      sizeBytes: msg.audio.file_size,
      name: msg.audio.file_name || `audio-${msg.message_id}.mp3`,
      mimeType: msg.audio.mime_type || 'audio/mpeg',
      kind: 'audio'
    })
  }
  if (msg.video) {
    out.push({
      id: attachmentId(msg.video.file_unique_id, out.length),
      key: msg.video.file_id,
      sizeBytes: msg.video.file_size,
      name: msg.video.file_name || `video-${msg.message_id}.mp4`,
      // A video must not reach the model as an image because of a sender-set MIME type.
      mimeType: msg.video.mime_type?.startsWith('video/') ? msg.video.mime_type : 'video/mp4',
      kind: 'video'
    })
  }
  if (msg.video_note) {
    out.push({
      id: attachmentId(msg.video_note.file_unique_id, out.length),
      key: msg.video_note.file_id,
      sizeBytes: msg.video_note.file_size,
      name: `video-note-${msg.message_id}.mp4`,
      mimeType: 'video/mp4',
      kind: 'video'
    })
  }
  return out
}

export function mapTelegramDownloadError(error: unknown): InboundAttachmentError {
  if (error instanceof InboundAttachmentError) {
    return error
  }
  if (error instanceof TelegramApiError) {
    const kind =
      error.kind === 'file_too_large' || /file is too big/i.test(error.description)
        ? 'too_large'
        : error.httpStatus === 403
          ? 'permission'
          : 'failed'
    return new InboundAttachmentError(kind, error.message)
  }
  return new InboundAttachmentError('failed')
}

/** Tries again when the connection drops; `signal` and one overall deadline cover every try. */
export async function downloadTelegramFile(
  client: TelegramBotApiClient,
  fileId: string,
  maxBytes: number,
  signal?: AbortSignal
): Promise<Buffer> {
  const deadline = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
  const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline
  bounded.throwIfAborted()
  for (const delayMs of DOWNLOAD_RETRY_DELAYS_MS) {
    try {
      return await downloadTelegramFileOnce(client, fileId, maxBytes, bounded)
    } catch (error) {
      if (bounded.aborted || !isRetryableDownloadError(error)) {
        throw error
      }
      await abortableDelay(delayMs, bounded)
      bounded.throwIfAborted()
    }
  }
  return downloadTelegramFileOnce(client, fileId, maxBytes, bounded)
}

async function downloadTelegramFileOnce(
  client: TelegramBotApiClient,
  fileId: string,
  maxBytes: number,
  signal: AbortSignal
): Promise<Buffer> {
  const file = await client.getFile(fileId, signal)
  if (file.file_size !== undefined && file.file_size > maxBytes) {
    throw new InboundAttachmentError('too_large')
  }
  if (!file.file_path) {
    throw new InboundAttachmentError('failed')
  }
  // The download URL holds the token; it stays inside the transport, and errors here are not kept.
  return Buffer.from(await client.downloadFile(file.file_path, signal, maxBytes))
}

export async function prepareInboundTelegramText(
  client: TelegramBotApiClient,
  msg: TelegramMessage,
  target: TelegramConversationTarget,
  parts: (string | undefined)[],
  claimNotices: () => Promise<boolean>,
  options?: {
    agent?: string
    ensureChat?: () => Promise<unknown> | undefined
    signal?: AbortSignal
  }
): Promise<{ text: string; images: string[] }> {
  const threadId = target.threadId
  const { telegramBotId, chatId } = target
  const ref = formatTelegramMessageRef(telegramBotId, chatId, msg.message_id, threadId)
  const resolved = await resolveInboundAttachments(
    {
      listAttachments: listTelegramAttachments,
      listMore: (more) =>
        formatConnectorFileLines(
          more.map((file) => ({ ...file, type: file.mimeType })),
          ref,
          'telegram'
        ),
      async downloadAttachment(item, { maxBytes, signal }) {
        try {
          return await downloadTelegramFile(client, item.key, maxBytes, signal)
        } catch (error) {
          throw mapTelegramDownloadError(error)
        }
      }
    },
    msg,
    options
  )
  if (options?.signal?.aborted) {
    return { text: '', images: [] }
  }
  // Claimed once per message, so a retried update does not post its skip notice again.
  if (resolved.notice && (await claimNotices())) {
    await client
      .sendMessage({
        chatId: target.chatId,
        chatType: msg.chat.type,
        text: resolved.notice,
        messageThreadId: threadId,
        replyToMessageId: msg.message_id
      })
      .catch(() => undefined)
  }
  return {
    text: formatInboundPromptWithAttachments(parts, resolved.promptLines),
    images: resolved.inlineImagePaths
  }
}

/** Sends a long answer as reply.md with a short summary caption. */
export function sendReplyDocument(
  p: {
    client: TelegramBotApiClient
    target: { chatId: number }
    markdown: string
    disableNotification?: boolean
  },
  footer: string,
  messageThreadId: number | undefined,
  replyToMessageId: number | undefined
): Promise<TelegramMessage> {
  // Shortened before escaping and around the whole footer, so the caption never ends mid-tag.
  let room = 600
  let summary = escapeTelegramHtml(buildReplyDocumentSummary(p.markdown, room))
  while (summary.length + footer.length > TELEGRAM_MAX_CAPTION_CHARS && room > 0) {
    room -= 50
    summary = escapeTelegramHtml(buildReplyDocumentSummary(p.markdown, room))
  }
  return p.client.sendDocument({
    chatId: p.target.chatId,
    document: Buffer.from(p.markdown, 'utf8'),
    filename: 'reply.md',
    mimeType: 'text/markdown',
    caption: `${summary}${footer}`,
    parseMode: 'HTML',
    messageThreadId,
    replyToMessageId,
    disableNotification: p.disableNotification
  })
}

/** Whether the sender's own words @mention the assistant. Narrower than isBotAddressed, which admits
 *  messages: only what Telegram marked as a mention or a command to it, outside quotes, forwards and
 *  inline results. */
export function senderMentionsTelegramBot(
  msg: TelegramMessage,
  { telegramBotId, botUsername }: Pick<TelegramBotRef, 'telegramBotId' | 'botUsername'>
): boolean {
  const target = `@${botUsername.toLowerCase()}`
  return (msg.album ?? [msg]).some((item) => {
    const text = item.text ?? item.caption ?? ''
    const entities = item.entities ?? item.caption_entities ?? []
    const quotes = entities.filter((e) => e.type.endsWith('blockquote'))
    return (
      !item.forward_origin &&
      !item.via_bot &&
      entities.some((e) => {
        const words = text.slice(e.offset, e.offset + e.length).toLowerCase()
        return (
          ((e.type === 'mention' && words === target) ||
            (e.type === 'bot_command' && words.endsWith(target)) ||
            (e.type === 'text_mention' && String(e.user?.id) === telegramBotId)) &&
          !quotes.some((q) => e.offset >= q.offset && e.offset < q.offset + q.length)
        )
      })
    )
  })
}

export function buildTelegramStartInput(
  routed: TelegramRoutedMessage,
  text: string,
  images: string[]
): ConnectorStartInput {
  const asker: ConnectorAsker = {
    userId: routed.senderId,
    name: routed.senderName,
    role: routed.role,
    ...(routed.message.from?.is_bot ? { app: true as const } : {}),
    place: {
      kind: routed.isDm ? 'direct_message' : 'group_message',
      id: routed.message.chat.title ?? `@${routed.botRef.botUsername}`
    },
    text,
    context: routed.context
  }
  const mentioned = !routed.isDm && senderMentionsTelegramBot(routed.message, routed.botRef)
  const wordless =
    !hasTelegramAttachments(routed.message) && !hasWordsOfItsOwn(routed.message, routed.botRef)
  return {
    agent: routed.bot.agent,
    target: { kind: 'bot', botId: routed.bot.id },
    prompt: text,
    asker: {
      ...asker,
      ...(routed.message.forward_origin
        ? { note: FORWARDED_NOTE }
        : deliveryNote({ mentioned, asker }, [], null))
    },
    reply: {
      account: telegramReplyAccount(routed.target.telegramBotId),
      ...(routed.botRef.installationId ? { bindingId: routed.botRef.installationId } : {})
    },
    ...(images.length > 0 ? { images } : {}),
    ...(routed.message.forward_origin || wordless ? { notAnAnswer: true as const } : {})
  }
}
