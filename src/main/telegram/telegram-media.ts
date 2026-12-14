// Telegram attachment adapter (20 MB Bot API limit) on the shared inbound pipeline, and reply.md upload.
import {
  formatInboundPromptWithAttachments,
  InboundAttachmentError,
  resolveInboundAttachments,
  type InboundAttachmentItem,
  type PlatformAttachmentAdapter,
  type SaveInboundAttachment
} from '../external-conversations/connector-inbound-attachments'
import { TelegramApiError, type TelegramMessage } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import {
  buildReplyDocumentSummary,
  escapeTelegramHtml,
  TELEGRAM_MAX_CAPTION_CHARS
} from './telegram-format'

export type SaveTelegramFile = SaveInboundAttachment

export function listTelegramAttachments(msg: TelegramMessage): InboundAttachmentItem[] {
  const out: InboundAttachmentItem[] = []
  if (msg.photo && msg.photo.length > 0) {
    const largest = msg.photo.reduce((best, cur) =>
      (cur.file_size ?? cur.width * cur.height) >= (best.file_size ?? best.width * best.height)
        ? cur
        : best
    )
    out.push({
      key: largest.file_id,
      sizeBytes: largest.file_size,
      name: `photo-${msg.message_id}.jpg`,
      mimeType: 'image/jpeg',
      kind: 'image'
    })
  }
  if (msg.document) {
    out.push({
      key: msg.document.file_id,
      sizeBytes: msg.document.file_size,
      name: msg.document.file_name || `file-${msg.message_id}`,
      mimeType: msg.document.mime_type || 'application/octet-stream',
      kind: 'file'
    })
  }
  if (msg.voice) {
    out.push({
      key: msg.voice.file_id,
      sizeBytes: msg.voice.file_size,
      name: `voice-${msg.message_id}.ogg`,
      mimeType: msg.voice.mime_type || 'audio/ogg',
      kind: 'audio'
    })
  }
  if (msg.audio) {
    out.push({
      key: msg.audio.file_id,
      sizeBytes: msg.audio.file_size,
      name: msg.audio.file_name || `audio-${msg.message_id}.mp3`,
      mimeType: msg.audio.mime_type || 'audio/mpeg',
      kind: 'audio'
    })
  }
  if (msg.video) {
    out.push({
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
      key: msg.video_note.file_id,
      sizeBytes: msg.video_note.file_size,
      name: `video-note-${msg.message_id}.mp4`,
      mimeType: 'video/mp4',
      kind: 'video'
    })
  }
  return out
}

function mapTelegramDownloadError(error: unknown, signal: AbortSignal): InboundAttachmentError {
  if (error instanceof InboundAttachmentError) {
    return error
  }
  if (error instanceof TelegramApiError) {
    if (error.kind === 'file_too_large' || /file is too big/i.test(error.description)) {
      return new InboundAttachmentError('too_large', error.message)
    }
    if (error.httpStatus === 403) {
      return new InboundAttachmentError('permission', error.message)
    }
    if (error.httpStatus === 404) {
      return new InboundAttachmentError('unavailable', error.message)
    }
    return new InboundAttachmentError('failed', error.message)
  }
  if (signal.aborted) {
    return new InboundAttachmentError('timeout')
  }
  return new InboundAttachmentError('failed')
}

export function createTelegramAttachmentAdapter(
  client: TelegramBotApiClient
): PlatformAttachmentAdapter<TelegramMessage> {
  return {
    source: 'telegram',
    listAttachments: listTelegramAttachments,
    async downloadAttachment(item, { maxBytes, signal }) {
      try {
        const file = await client.getFile(item.key, signal)
        if (file.file_size !== undefined && file.file_size > maxBytes) {
          throw new InboundAttachmentError('too_large')
        }
        if (!file.file_path) {
          throw new InboundAttachmentError('unavailable')
        }
        // The download URL holds the token; it stays inside the transport, and errors here are not kept.
        return Buffer.from(await client.downloadFile(file.file_path, signal, maxBytes))
      } catch (error) {
        throw mapTelegramDownloadError(error, signal)
      }
    }
  }
}

export async function prepareInboundTelegramMessage(input: {
  client: TelegramBotApiClient
  message: TelegramMessage
  target: { chatId: number; kind: 'dm' | 'topic' | 'chain'; threadId?: number }
  parts: readonly (string | undefined)[]
  claimNotices: () => Promise<boolean>
  agent?: string
  saveFile?: SaveTelegramFile
  ensureChat?: () => Promise<unknown> | undefined
}): Promise<{ text: string; images: string[] }> {
  const resolved = await resolveInboundAttachments(
    createTelegramAttachmentAdapter(input.client),
    input.message,
    {
      agent: input.agent,
      saveFile: input.saveFile,
      ensureChat: input.ensureChat
    }
  )
  const threadId = input.target.kind === 'topic' ? input.target.threadId : undefined
  // Claimed once per message, so a retried update does not post its skip notice again.
  if (resolved.notice && (await input.claimNotices())) {
    await input.client
      .sendMessage({
        chatId: input.target.chatId,
        chatType: input.message.chat.type,
        text: resolved.notice,
        messageThreadId: threadId,
        replyToMessageId: input.message.message_id
      })
      .catch(() => undefined)
  }
  return {
    text: formatInboundPromptWithAttachments(input.parts, resolved.promptLines),
    images: resolved.inlineImagePaths
  }
}

/** Sends a long answer as reply.md with a short summary caption. */
export function sendReplyDocument(
  p: { client: TelegramBotApiClient; target: { chatId: number }; markdown: string },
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
    replyToMessageId
  })
}
