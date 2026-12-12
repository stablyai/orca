// Inbound Telegram files saved for the turn (20 MB Bot API limit), and reply.md upload.
import { TelegramApiError, type TelegramMessage } from './telegram-api-types'
import { rememberTelegramImage } from './telegram-asker-images'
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
  filename: string
  mimeType: string
  fileSize?: number
  /** Where it was saved on this computer; absent with `missing`. */
  path?: string
  missing?: 'too_large' | 'failed'
}

/** Saves a downloaded file where a chat's attachments live; returns its path. */
export type SaveTelegramFile = (name: string, bytes: Buffer) => Promise<string>

// The image types a turn can show; any other file, images included, is handed over by its path only.
const TURN_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
const MISSING_REASON = {
  too_large: 'Telegram lets bots download files up to 20 MB',
  failed: 'it could not be downloaded'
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
  if (msg.video) {
    out.push({
      fileId: msg.video.file_id,
      fileSize: msg.video.file_size,
      filename: msg.video.file_name || `video-${msg.message_id}.mp4`,
      // Why: a video must not reach the model as an image because of a sender-set MIME type.
      mimeType: msg.video.mime_type?.startsWith('video/') ? msg.video.mime_type : 'video/mp4'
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
  msg: TelegramMessage,
  save: SaveTelegramFile
): Promise<TelegramInboundMediaResult> {
  const attachments: TelegramInboundAttachmentMeta[] = []
  const notices: string[] = []
  const tooLarge = (size?: number) => size !== undefined && size > TELEGRAM_MAX_INBOUND_FILE_BYTES
  for (const item of collectCandidateFiles(msg)) {
    // One line per file: a name with a line break would split the request's list.
    const filename = item.filename.replace(/[\r\n\u2028\u2029]+/g, ' ')
    const meta = { filename, mimeType: item.mimeType, fileSize: item.fileSize }
    try {
      const file = tooLarge(item.fileSize) ? null : await client.getFile(item.fileId)
      const size = file?.file_size ?? item.fileSize
      if (!file || tooLarge(size)) {
        notices.push(TELEGRAM_OVERSIZED_FILE_NOTICE)
        attachments.push({ ...meta, fileSize: size, missing: 'too_large' })
        continue
      }
      if (!file.file_path) {
        throw new Error('no file path')
      }
      // The download URL holds the token; it stays inside the transport, and errors here are not kept.
      const bytes = Buffer.from(await client.downloadFile(file.file_path))
      const path = await save(filename, bytes)
      if (TURN_IMAGE_TYPES.has(item.mimeType)) {
        rememberTelegramImage(path)
      }
      attachments.push({ ...meta, fileSize: size ?? bytes.byteLength, path })
    } catch (error) {
      const big = isOversizedError(error)
      notices.push(big ? TELEGRAM_OVERSIZED_FILE_NOTICE : TELEGRAM_MEDIA_ERROR_NOTICE)
      attachments.push({ ...meta, missing: big ? 'too_large' : 'failed' })
    }
  }
  return { attachments, notices }
}

/** The line the agent reads for one file: where it was saved, or why it was not. */
function attachmentLine(a: TelegramInboundAttachmentMeta): string {
  const about = `${a.filename} (${a.mimeType}${a.fileSize !== undefined ? `, ${a.fileSize} bytes` : ''})`
  if (!a.path) {
    return `[file: ${about}, not attached: ${MISSING_REASON[a.missing ?? 'failed']}]`
  }
  return `[${TURN_IMAGE_TYPES.has(a.mimeType) ? 'image' : 'file'}: ${about}, saved at ${a.path}]`
}

export async function prepareInboundTelegramText(
  client: TelegramBotApiClient,
  msg: TelegramMessage,
  target: { chatId: number; kind: 'dm' | 'topic' | 'chain'; threadId?: number },
  parts: (string | undefined)[],
  claimNotices: () => Promise<boolean>,
  save: SaveTelegramFile
): Promise<string> {
  const media = await inspectInboundTelegramMedia(client, msg, save)
  const threadId = target.kind === 'topic' ? target.threadId : undefined
  // Claimed once per message, so a retried update does not post its skip notices again.
  const notices = media.notices.length > 0 && (await claimNotices()) ? media.notices : []
  for (const notice of notices) {
    await client
      .sendMessage({
        chatId: target.chatId,
        chatType: msg.chat.type,
        text: notice,
        messageThreadId: threadId,
        replyToMessageId: msg.message_id
      })
      .catch(() => undefined)
  }
  // Last, so telegramAskerImages reads them as the request's list.
  const attach = media.attachments.map(attachmentLine).join('\n')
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
