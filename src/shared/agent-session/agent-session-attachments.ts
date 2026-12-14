// The execution host owns chat attachments; paired clients upload bytes, local pastes write in place, and agents receive only host paths.

import type { ImportSkipReason } from '../file-import/filesystem-import-result'
import { englishTranslate, type CopyTranslate } from '../i18n/english-translate'

/** Host userData store name; clients recognize stored paths without a round trip. */
export const AGENT_SESSION_ATTACHMENTS_DIR_NAME = 'agent-session-attachments'

export const AGENT_SESSION_ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024

/** Rounds up, so a size over a ceiling never renders as the ceiling itself. */
export function formatByteCeiling(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (Math.ceil(value * 10) / 10 >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const rounded = Math.ceil(value * 10) / 10
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} ${units[unit]}`
}

export const uploadOverLimitMessage = (
  sourcePath: string,
  byteLength: number,
  translate: CopyTranslate = englishTranslate
): string =>
  translate(
    'nativeChat.attachments.upload.overLimit',
    "'{{fileName}}' is {{fileSize}}, over the {{limit}} chat attachment limit",
    {
      fileName: sourcePath.split(/[\\/]/).findLast((part) => part.length > 0) ?? sourcePath,
      fileSize: formatByteCeiling(byteLength),
      limit: formatByteCeiling(AGENT_SESSION_ATTACHMENT_MAX_BYTES)
    }
  )

export type AgentSessionAttachmentRefusalKind =
  | 'over-limit'
  | 'missing'
  | 'permission-denied'
  | 'old-host'
  | 'symlink'
  | 'unsupported'

// Agents shrink images before their APIs see them, so these bound host memory, not API limits.
export const AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT = 20
export const AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES = 64 * 1024 * 1024

/** 384 KiB of bytes is 512 KiB of base64 on the wire, the same frame size file imports use. */
export const AGENT_SESSION_ATTACHMENT_CHUNK_BYTES = 384 * 1024

export const AGENT_SESSION_ATTACHMENT_CHUNK_BASE64_CHARS =
  (AGENT_SESSION_ATTACHMENT_CHUNK_BYTES / 3) * 4

export const AGENT_SESSION_ATTACHMENT_NAME_MAX_BYTES = 200

/** Bytes a padded base64 string decodes to, without decoding it. */
export function base64DecodedByteLength(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return (base64.length / 4) * 3 - padding
}

/** Append whole base64 groups at byte offsets; even empty files require an empty append before commit. */
export function* agentSessionAttachmentAppends(
  contentBase64: string
): Generator<{ offset: number; contentBase64: string }> {
  let charOffset = 0
  do {
    yield {
      offset: (charOffset / 4) * 3,
      contentBase64: contentBase64.slice(
        charOffset,
        charOffset + AGENT_SESSION_ATTACHMENT_CHUNK_BASE64_CHARS
      )
    }
    charOffset += AGENT_SESSION_ATTACHMENT_CHUNK_BASE64_CHARS
  } while (charOffset < contentBase64.length)
}

export type AgentSessionAttachmentUploadStartResult = { uploadId: string }
export type AgentSessionAttachmentUploadCommitResult = {
  path: string
  name: string
  byteLength: number
}

/** Preview routing only; the host still validates real-path access before reading. */
export function isAgentSessionAttachmentStorePath(filePath: string): boolean {
  return filePath.split(/[\\/]/).includes(AGENT_SESSION_ATTACHMENTS_DIR_NAME)
}

const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The store's own `<upload id>/<name>` layout, whose files never change once committed. */
export function isCommittedAgentSessionAttachmentPath(filePath: string): boolean {
  const segments = filePath.split(/[\\/]/)
  const store = segments.lastIndexOf(AGENT_SESSION_ATTACHMENTS_DIR_NAME)
  const name = segments[store + 2]
  return (
    store !== -1 &&
    store === segments.length - 3 &&
    UPLOAD_ID.test(segments[store + 1] ?? '') &&
    !!name &&
    name !== '.upload.part'
  )
}

/** The upload a stored path belongs to, read from the segment after the store's directory. */
export function agentSessionAttachmentUploadIdOfPath(filePath: string): string | undefined {
  const segments = filePath.split(/[\\/]/)
  const store = segments.lastIndexOf(AGENT_SESSION_ATTACHMENTS_DIR_NAME)
  return store === -1 ? undefined : segments[store + 1]?.toLowerCase()
}

// Windows refuses these as a file's name whatever its extension, and drops trailing dots and spaces.
const WINDOWS_DEVICE_NAME =
  /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

/** Whole characters from the start of `text` that fit in `maxBytes` of UTF-8. */
function truncateUtf8(text: string, maxBytes: number): string {
  let kept = ''
  let bytes = 0
  for (const character of text) {
    bytes += utf8ByteLength(character)
    if (bytes > maxBytes) {
      break
    }
    kept += character
  }
  return kept
}

/** Preserve meaningful filenames/extensions while limiting the final path segment to portable UTF-8 byte length and Windows-safe names. */
export function sanitizeAgentSessionAttachmentName(name: string): string {
  const leaf = name.split(/[\\/]/).findLast((part) => part.length > 0) ?? ''
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const cleaned = leaf.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').trim()
  let visible = cleaned.replace(/^\.+/, '').replace(/[. ]+$/, '')
  if (visible.length === 0) {
    return 'attachment'
  }
  const firstDot = visible.indexOf('.')
  if (WINDOWS_DEVICE_NAME.test(firstDot > 0 ? visible.slice(0, firstDot) : visible)) {
    visible = `_${visible}`
  }
  if (utf8ByteLength(visible) <= AGENT_SESSION_ATTACHMENT_NAME_MAX_BYTES) {
    return visible
  }
  const extensionAt = visible.lastIndexOf('.')
  const extension =
    extensionAt > 0 && utf8ByteLength(visible.slice(extensionAt)) <= 16
      ? visible.slice(extensionAt)
      : ''
  const stem = visible.slice(0, visible.length - extension.length)
  const truncated =
    truncateUtf8(stem, AGENT_SESSION_ATTACHMENT_NAME_MAX_BYTES - utf8ByteLength(extension)) +
    extension
  // Cutting can expose a trailing dot or space, which Windows drops from a name.
  return truncated.replace(/[. ]+$/, '') || 'attachment'
}

/** Recheck pairing per call and server identity per chunk; re-pairing or server replacement aborts uploads. */
export type AgentSessionAttachmentUploadTarget = {
  environmentId: string
  sessionId: string
  expectedEnvironmentPairingRevision?: number
  expectedEnvironmentRuntimeId: string
  /** True only when the host advertises `agent-session.attachment-pipelined-upload.v1`. */
  pipelinedChunks?: boolean
  /** True only when the host advertises `agent-session.attachment-upload-stream.v1`. */
  streamedUpload?: boolean
}

/** Item composers keep the same upload target as their pending files when the bot changes chats. */
export function botItemAttachmentTarget(uid: string): string {
  return `item:${uid}`
}

export function agentSessionAttachmentUploadDestination(
  target: string
): { item: string } | { sessionId: string } {
  return target.startsWith('item:') ? { item: target.slice('item:'.length) } : { sessionId: target }
}

export type AgentSessionAttachmentPathUploadResult = {
  /** Input order; `path` is where the server stored the file. */
  uploaded: { sourcePath: string; path: string; sourceIndex?: number }[]
  skipped: { sourcePath: string; reason: ImportSkipReason; sourceIndex?: number }[]
  failed: {
    sourcePath: string
    reason: string
    sourceIndex?: number
    retryable?: false
    refusalKind?: AgentSessionAttachmentRefusalKind
    byteLength?: number
  }[]
}

export type AgentSessionAttachmentUploadProgressEvent = {
  requestId: string
  sourcePath: string
  sentBytes: number
  totalBytes: number
}

/** Save clipboard images into the runtimeEnvironmentId server's chat store rather than its temp directory. */
export type AgentSessionAttachmentClipboardTarget = Omit<
  AgentSessionAttachmentUploadTarget,
  'environmentId'
>

/** Extensions a pasted image's name can carry; the host picks one from the image's bytes. */
const AGENT_SESSION_PASTED_IMAGE_EXTENSIONS = [
  'png',
  'jpg',
  'gif',
  'webp',
  'heic',
  'heif',
  'avif',
  'tiff',
  'bmp'
] as const
type AgentSessionPastedImageExtension = (typeof AGENT_SESSION_PASTED_IMAGE_EXTENSIONS)[number]

/** Matches the `.png`, `.jpg`… suffix of a pasted image's name. */
export const AGENT_SESSION_PASTED_IMAGE_SUFFIX_SOURCE = `\\.(?:${AGENT_SESSION_PASTED_IMAGE_EXTENSIONS.join('|')})`

/** `orca-paste-…<ext>`, the name every pasted image gets, so it reads as "Pasted image"; null leaves unidentified bytes unnamed. */
export function agentSessionPastedImageName(
  now: number,
  unique: string,
  extension: AgentSessionPastedImageExtension | null = 'png'
): string {
  return extension ? `orca-paste-${now}-${unique}.${extension}` : `orca-paste-${now}-${unique}`
}

/** `orca-paste-…txt`, the name a long text paste saved as a file gets, so it reads as "Pasted text". */
export function agentSessionPastedTextName(now: number, unique: string): string {
  return `orca-paste-${now}-${unique}.txt`
}
