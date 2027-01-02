// Shared inbound attachment pipeline: caps, magic-byte sniffing, single-write storage, prompt lines, and one notice.
import { extname } from 'node:path'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import {
  detectImageFileSignature,
  type ImageFileSignature
} from '#shared/file-content/image-file-signature'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { askerImageLimits, MAX_ASKER_IMAGES } from './connector-asker-images'

export const MAX_INBOUND_ATTACHMENTS = MAX_ASKER_IMAGES
export const MAX_INBOUND_FILE_BYTES = 20 * 1024 * 1024
export const UNSUPPORTED_ATTACHMENT_NOTICE =
  'Skipped unsupported attachment (images, documents, audio, and video are supported).'
const INBOUND_ATTACHMENTS_BUDGET_MS = 60_000
const downloadSlots = new PrioritySemaphore(4)

type InboundAttachmentKind = 'image' | 'file' | 'audio' | 'video' | 'unsupported'
export type InboundAttachmentItem = {
  id?: string
  key: string
  name: string
  mimeType?: string
  sizeBytes?: number
  kind: InboundAttachmentKind
}
export type InboundAttachmentErrorKind =
  | 'too_large'
  | 'permission'
  | 'external_group'
  | 'restricted'
  | 'failed'

export class InboundAttachmentError extends Error {
  constructor(
    readonly kind: InboundAttachmentErrorKind,
    message?: string
  ) {
    super(message ?? kind)
    this.name = 'InboundAttachmentError'
  }
}

export type PlatformAttachmentAdapter<TMessage = unknown> = {
  listAttachments(message: TMessage): InboundAttachmentItem[]
  downloadAttachment(
    item: InboundAttachmentItem,
    opts: { maxBytes: number; signal: AbortSignal }
  ): Promise<Buffer>
  /** Lines that let the assistant fetch files over the count limit itself; without it, the sender is told. */
  listMore?(items: InboundAttachmentItem[]): string
}

type FailureReason = InboundAttachmentErrorKind | 'empty' | 'storage'

const downloadFailedNotice = (name: string): string =>
  `Could not download ${name}; please resend it or paste its text.`

const FAILURE_COPY: Record<FailureReason, { reason: string; notice: (name: string) => string }> = {
  too_large: {
    reason: 'over the 20 MB limit',
    notice: (name) => `Skipped ${name} (over the 20 MB limit).`
  },
  empty: { reason: 'empty file', notice: (name) => `Skipped empty file ${name}.` },
  permission: {
    reason: 'missing file permissions',
    notice: () => 'Could not read an attachment — check bot file permissions and retry.'
  },
  external_group: {
    reason: 'Feishu/Lark did not allow the download in this external group',
    notice: (name) =>
      `Could not read ${name}: Feishu/Lark didn't allow the download in this external group. Paste its text instead.`
  },
  restricted: {
    reason: 'downloads are restricted for this message or group',
    notice: (name) => `Could not read ${name}: downloads are restricted for this message or group.`
  },
  failed: { reason: 'could not be downloaded', notice: downloadFailedNotice },
  storage: { reason: 'could not be saved', notice: downloadFailedNotice }
}

const formatAbout = (name: string, mime?: string, size?: number): string => {
  const meta = [mime, size !== undefined ? `${size} bytes` : undefined].filter(Boolean)
  return meta.length > 0 ? `${name} (${meta.join(', ')})` : name
}

/** Sniffs image bytes (for image/file items only) and returns the stored filename, MIME type, and signature. */
export function classifyDownloadedAttachment(
  item: Pick<InboundAttachmentItem, 'kind' | 'name' | 'mimeType'>,
  bytes: Buffer,
  contentType?: string
): { fileName: string; mimeType?: string; sig: ImageFileSignature | null } {
  // Only image/file items may become inline images; video/audio stay path-only files.
  const sig = item.kind === 'image' || item.kind === 'file' ? detectImageFileSignature(bytes) : null
  const displayName = item.name || (item.kind === 'image' ? 'image' : 'file')
  const ext = sig ? extname(displayName) : ''
  const fileName = sig
    ? `${(ext ? displayName.slice(0, -ext.length) : displayName) || 'image'}.${sig.extension}`
    : displayName
  const mimeType = sig?.mimeType ?? (contentType?.split(';')[0]?.trim() || item.mimeType)
  return { fileName, ...(mimeType ? { mimeType } : {}), sig }
}

async function resolveAttachmentStore(ensureChat?: () => Promise<unknown> | undefined) {
  let store = getAgentSessionAttachmentStore()
  if (!store && ensureChat) {
    await Promise.resolve(ensureChat()).catch(() => undefined)
    store = getAgentSessionAttachmentStore()
  }
  return store
}

type StoreFile = (name: string, bytes: Buffer) => Promise<string>
type ItemOutcome =
  | { kind: 'failed'; reason: FailureReason; size?: number }
  | { kind: 'saved'; fileName: string; path: string; size: number; sig: ImageFileSignature | null }

async function fetchAndStore<TMessage>(
  adapter: PlatformAttachmentAdapter<TMessage>,
  item: InboundAttachmentItem,
  displayName: string,
  storeFile: StoreFile | null,
  signal: AbortSignal
): Promise<ItemOutcome> {
  if (!item.key) {
    return { kind: 'failed', reason: 'failed', size: item.sizeBytes }
  }
  if (item.sizeBytes !== undefined && item.sizeBytes > MAX_INBOUND_FILE_BYTES) {
    return { kind: 'failed', reason: 'too_large', size: item.sizeBytes }
  }
  if (!storeFile) {
    return { kind: 'failed', reason: 'storage', size: item.sizeBytes }
  }
  let release: (() => void) | undefined
  try {
    release = await downloadSlots.acquire(0, signal)
    const bytes = await adapter.downloadAttachment(item, {
      maxBytes: MAX_INBOUND_FILE_BYTES,
      signal
    })
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_INBOUND_FILE_BYTES) {
      return {
        kind: 'failed',
        reason: bytes.byteLength === 0 ? 'empty' : 'too_large',
        size: bytes.byteLength
      }
    }
    const { fileName, sig } = classifyDownloadedAttachment({ ...item, name: displayName }, bytes)
    try {
      const path = await storeFile(fileName, bytes)
      return { kind: 'saved', fileName, path, size: bytes.byteLength, sig }
    } catch {
      return { kind: 'failed', reason: 'storage', size: bytes.byteLength }
    }
  } catch (error) {
    return {
      kind: 'failed',
      reason: error instanceof InboundAttachmentError ? error.kind : 'failed',
      size: item.sizeBytes
    }
  } finally {
    release?.()
  }
}

/** A name that can't end or break its prompt line. */
const promptFileName = (item: InboundAttachmentItem): string =>
  item.name.replace(/[\p{Cc}\u2028\u2029[\]]+/gu, ' ').trim() ||
  (item.kind === 'image' ? 'image' : 'file')

/** One prompt line per file, images inline while they fit the agent's limits; failures also give
 *  the sender a notice. */
function describeOutcomes(
  files: readonly { item: InboundAttachmentItem; name: string; out: ItemOutcome }[],
  limits: ReturnType<typeof askerImageLimits>,
  notices: Set<string>
): { promptLines: string[]; inlineImagePaths: string[] } {
  let remainingInlineBytes = limits.maxTotalBytes
  const inlineImagePaths: string[] = []
  const promptLines = files.map(({ item, name, out }) => {
    if (out.kind === 'failed') {
      const copy = FAILURE_COPY[out.reason]
      notices.add(copy.notice(name))
      return `[file: ${formatAbout(name, item.mimeType, out.size)}, not attached: ${copy.reason}]`
    }
    const inline =
      out.sig !== null && out.size <= limits.maxImageBytes && out.size <= remainingInlineBytes
    if (inline) {
      remainingInlineBytes -= out.size
      inlineImagePaths.push(out.path)
    }
    const claimed = item.kind === 'image' ? undefined : item.mimeType
    const mime = out.sig?.mimeType ?? claimed ?? 'application/octet-stream'
    return `[${inline ? 'image' : 'file'}: ${formatAbout(out.fileName, mime, out.size)}, saved at ${out.path}]`
  })
  return { promptLines, inlineImagePaths }
}

export async function resolveInboundAttachments<TMessage>(
  adapter: PlatformAttachmentAdapter<TMessage>,
  message: TMessage,
  options: {
    agent?: string
    ensureChat?: () => Promise<unknown> | undefined
    signal?: AbortSignal
  } = {}
): Promise<{ promptLines: string[]; inlineImagePaths: string[]; notice: string | null }> {
  const allItems = adapter.listAttachments(message)
  if (allItems.length === 0) {
    return { promptLines: [], inlineImagePaths: [], notice: null }
  }
  const limits = askerImageLimits(options.agent)
  const notices = new Set<string>()
  // A file no one can download is reported like any other, even past the count limit.
  const taken = allItems.filter(
    (item, i) =>
      i < MAX_INBOUND_ATTACHMENTS ||
      (adapter.listMore && (item.sizeBytes ?? 0) > MAX_INBOUND_FILE_BYTES)
  )
  const more = allItems.filter((item) => !taken.includes(item))
  if (more.length > 0 && !adapter.listMore) {
    notices.add(
      `Only the first ${MAX_INBOUND_ATTACHMENTS} attachments were attached; send the rest separately.`
    )
  }

  const downloadable = taken.flatMap((item) =>
    item.kind === 'unsupported' ? [] : [{ item, name: promptFileName(item) }]
  )
  if (downloadable.length < taken.length) {
    notices.add(UNSUPPORTED_ATTACHMENT_NOTICE)
  }

  const store = downloadable.length > 0 ? await resolveAttachmentStore(options.ensureChat) : null
  const storeFile: StoreFile | null = store ? (n, b) => store.storeFile(n, b) : null
  const timeout = AbortSignal.timeout(INBOUND_ATTACHMENTS_BUDGET_MS)
  const bounded = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  const outcomes = await Promise.all(
    downloadable.map(({ item, name }) => fetchAndStore(adapter, item, name, storeFile, bounded))
  )

  const { promptLines, inlineImagePaths } = describeOutcomes(
    downloadable.map((file, i) => ({ ...file, out: outcomes[i]! })),
    limits,
    notices
  )
  if (more.length > 0 && adapter.listMore) {
    promptLines.push(adapter.listMore(more))
  }
  return {
    promptLines,
    inlineImagePaths,
    notice: notices.size > 0 ? [...notices].join('\n') : null
  }
}

export const formatInboundPromptWithAttachments = (
  parts: readonly (string | undefined)[],
  promptLines: readonly string[]
): string => [...parts, promptLines.join('\n')].filter(Boolean).join('\n\n').trim()
