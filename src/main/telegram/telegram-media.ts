// Inbound Telegram media metadata inspection with 20 MB Bot API guard (never buffers unused bytes), and reply.md upload.
import { TelegramApiError, type TelegramMessage } from './telegram-api-types'
import { telegramImageLine } from './telegram-asker-images'
import { TELEGRAM_MAX_INBOUND_FILE_BYTES, type TelegramBotApiClient } from './telegram-bot-api'
import {
  buildReplyDocumentSummary,
  escapeTelegramHtml,
  TELEGRAM_MAX_CAPTION_CHARS
} from './telegram-format'

export const TELEGRAM_OVERSIZED_FILE_NOTICE =
  'Telegram limits bot file downloads to 20 MB — this file was skipped.'
export const TELEGRAM_MEDIA_ERROR_NOTICE =
  'Could not inspect this Telegram attachment — please retry or paste its text.'

export type TelegramInboundAttachmentMeta = {
  fileId: string
  filename: string
  mimeType: string
  fileSize?: number
}

export type TelegramInboundMediaResult = {
  attachments: TelegramInboundAttachmentMeta[]
  notices: string[]
}

type CandidateFile = {
  fileId: string
  fileSize?: number
  filename: string
  mimeType: string
}

function collectCandidateFiles(msg: TelegramMessage): CandidateFile[] {
  const out: CandidateFile[] = []
  if (msg.photo && msg.photo.length > 0) {
    const largest = msg.photo.reduce((best, cur) =>
      (cur.file_size ?? cur.width * cur.height) >= (best.file_size ?? best.width * best.height)
        ? cur
        : best
    )
    out.push({
      fileId: largest.file_id,
      fileSize: largest.file_size,
      filename: `photo-${msg.message_id}.jpg`,
      mimeType: 'image/jpeg'
    })
  }
  if (msg.document) {
    out.push({
      fileId: msg.document.file_id,
      fileSize: msg.document.file_size,
      filename: msg.document.file_name || `file-${msg.message_id}`,
      mimeType: msg.document.mime_type || 'application/octet-stream'
    })
  }
  if (msg.voice) {
    out.push({
      fileId: msg.voice.file_id,
      fileSize: msg.voice.file_size,
      filename: `voice-${msg.message_id}.ogg`,
      mimeType: msg.voice.mime_type || 'audio/ogg'
    })
  }
  if (msg.audio) {
    out.push({
      fileId: msg.audio.file_id,
      fileSize: msg.audio.file_size,
      filename: msg.audio.file_name || `audio-${msg.message_id}.mp3`,
      mimeType: msg.audio.mime_type || 'audio/mpeg'
    })
  }
  if (msg.video_note) {
    out.push({
      fileId: msg.video_note.file_id,
      fileSize: msg.video_note.file_size,
      filename: `video-note-${msg.message_id}.mp4`,
      mimeType: 'video/mp4'
    })
  }
  return out
}

function isOversizedError(error: unknown): boolean {
  return (
    error instanceof TelegramApiError &&
    (error.kind === 'file_too_large' || /file is too big/i.test(error.description))
  )
}

export async function inspectInboundTelegramMedia(
  client: TelegramBotApiClient,
  msg: TelegramMessage
): Promise<TelegramInboundMediaResult> {
  const candidates = collectCandidateFiles(msg)
  const attachments: TelegramInboundAttachmentMeta[] = []
  const notices: string[] = []
  for (const item of candidates) {
    if (item.fileSize !== undefined && item.fileSize > TELEGRAM_MAX_INBOUND_FILE_BYTES) {
      notices.push(TELEGRAM_OVERSIZED_FILE_NOTICE)
      continue
    }
    try {
      const meta = await client.getFile(item.fileId)
      const size = meta.file_size ?? item.fileSize
      if (size !== undefined && size > TELEGRAM_MAX_INBOUND_FILE_BYTES) {
        notices.push(TELEGRAM_OVERSIZED_FILE_NOTICE)
        continue
      }
      attachments.push({
        fileId: item.fileId,
        filename: item.filename,
        mimeType: item.mimeType,
        fileSize: size
      })
    } catch (error) {
      notices.push(
        isOversizedError(error) ? TELEGRAM_OVERSIZED_FILE_NOTICE : TELEGRAM_MEDIA_ERROR_NOTICE
      )
    }
  }
  return { attachments, notices }
}

export async function prepareInboundTelegramText(
  client: TelegramBotApiClient,
  msg: TelegramMessage,
  target: { chatId: number; kind: 'dm' | 'topic' | 'chain'; threadId?: number },
  parts: (string | undefined)[],
  claimNotices: () => Promise<boolean>
): Promise<string> {
  const media = await inspectInboundTelegramMedia(client, msg)
  const threadId = target.kind === 'topic' ? target.threadId : undefined
  // Claimed once per message, so a retried update does not post its skip notices again.
  const notices = media.notices.length > 0 && (await claimNotices()) ? media.notices : []
  for (const notice of notices) {
    await client
      .sendMessage({
        chatId: target.chatId,
        text: notice,
        messageThreadId: threadId,
        replyToMessageId: msg.message_id
      })
      .catch(() => undefined)
  }
  // Images go with the turn (telegramAskerImages reads these lines, so they come last); other files
  // are named only, and say so.
  const isImage = (a: TelegramInboundAttachmentMeta) => a.mimeType.startsWith('image/')
  const attach = [
    ...media.attachments
      .filter((a) => !isImage(a))
      .map(
        (a) =>
          `[Attachment: ${a.filename} (${a.mimeType}${a.fileSize !== undefined ? `, ${a.fileSize} bytes` : ''}), not attached: only images come through]`
      ),
    ...media.attachments.filter(isImage).map((a) => telegramImageLine(a.filename, a.fileId))
  ].join('\n')
  return [...parts, attach].filter(Boolean).join('\n\n').trim()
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
