// Shared inbound attachment pipeline: caps, magic-byte sniffing, single-write storage, prompt lines, and one notice.
import { extname } from 'node:path'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import {
  detectImageFileSignature,
  type ImageFileSignature
} from '../../shared/file-content/image-file-signature'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { askerImageLimits, MAX_ASKER_IMAGES } from './connector-asker-images'

export const MAX_INBOUND_ATTACHMENTS = MAX_ASKER_IMAGES
export const MAX_INBOUND_FILE_BYTES = 20 * 1024 * 1024
export const UNSUPPORTED_ATTACHMENT_NOTICE =
  'Skipped unsupported attachment (images, documents, audio, and video are supported).'
const INBOUND_ATTACHMENTS_BUDGET_MS = 60_000
const downloadSlots = new PrioritySemaphore(4)

export type InboundAttachmentKind = 'image' | 'file' | 'audio' | 'video' | 'unsupported'
export type InboundAttachmentItem = {
  key: string
  name: string
  mimeType?: string
  sizeBytes?: number
  kind: InboundAttachmentKind
}
export type InboundAttachmentErrorKind = 'too_large' | 'permission' | 'failed'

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
  failed: { reason: 'could not be downloaded', notice: downloadFailedNotice },
  storage: { reason: 'could not be saved', notice: downloadFailedNotice }
}

const formatAbout = (name: string, mime?: string, size?: number): string => {
  const meta = [mime, size !== undefined ? `${size} bytes` : undefined].filter(Boolean)
  return meta.length > 0 ? `${name} (${meta.join(', ')})` : name
}

const storedName = (name: string, sig: ImageFileSignature | null): string => {
  if (!sig) {
    return name
  }
  const ext = extname(name)
  return `${(ext ? name.slice(0, -ext.length) : name) || 'image'}.${sig.extension}`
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
type ReleaseFile = (path: string) => Promise<void>
type ItemOutcome =
  | { kind: 'failed'; reason: FailureReason; size?: number }
  | { kind: 'saved'; fileName: string; path: string; size: number; sig: ImageFileSignature | null }

/** Releases staged store files that were omitted or dropped before handing off to a chat turn. */
export async function releaseInboundAttachmentPaths(paths: readonly string[]): Promise<void> {
  if (paths.length === 0) {
    return
  }
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    return
  }
  await Promise.all(paths.map((filePath) => store.releaseStoredFile(filePath)))
}

async function fetchAndStore<TMessage>(
  adapter: PlatformAttachmentAdapter<TMessage>,
  item: InboundAttachmentItem,
  displayName: string,
  storeFile: StoreFile | null,
  releaseFile: ReleaseFile | null,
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
    // Only image/file items may become inline images; video/audio stay path-only files.
    const sig =
      item.kind === 'image' || item.kind === 'file' ? detectImageFileSignature(bytes) : null
    const fileName = storedName(displayName, sig)
    if (signal.aborted) {
      return { kind: 'failed', reason: 'failed', size: bytes.byteLength }
    }
    try {
      const path = await storeFile(fileName, bytes)
      if (signal.aborted) {
        await releaseFile?.(path)
        return { kind: 'failed', reason: 'failed', size: bytes.byteLength }
      }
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

export async function resolveInboundAttachments<TMessage>(
  adapter: PlatformAttachmentAdapter<TMessage>,
  message: TMessage,
  options: {
    agent?: string
    ensureChat?: () => Promise<unknown> | undefined
    signal?: AbortSignal
  } = {}
): Promise<{
  promptLines: string[]
  inlineImagePaths: string[]
  storedPaths: string[]
  promptLinePaths: (string | undefined)[]
  notice: string | null
}> {
  const allItems = adapter.listAttachments(message)
  if (allItems.length === 0) {
    return {
      promptLines: [],
      inlineImagePaths: [],
      storedPaths: [],
      promptLinePaths: [],
      notice: null
    }
  }
  const limits = askerImageLimits(options.agent)
  let remainingInlineBytes = limits.maxTotalBytes
  const notices = new Set<string>()
  if (allItems.length > MAX_INBOUND_ATTACHMENTS) {
    notices.add(
      `Only the first ${MAX_INBOUND_ATTACHMENTS} attachments were attached; send the rest separately.`
    )
  }

  const downloadable: { item: InboundAttachmentItem; name: string }[] = []
  for (const item of allItems.slice(0, MAX_INBOUND_ATTACHMENTS)) {
    if (item.kind === 'unsupported') {
      notices.add(UNSUPPORTED_ATTACHMENT_NOTICE)
    } else {
      downloadable.push({
        item,
        name:
          item.name.replace(/[\p{Cc}\u2028\u2029[\]]+/gu, ' ').trim() ||
          (item.kind === 'image' ? 'image' : 'file')
      })
    }
  }

  const store = downloadable.length > 0 ? await resolveAttachmentStore(options.ensureChat) : null
  const storeFile: StoreFile | null = store ? (n, b) => store.storeFile(n, b) : null
  const releaseFile: ReleaseFile | null = store ? (p) => store.releaseStoredFile(p) : null
  const timeout = AbortSignal.timeout(INBOUND_ATTACHMENTS_BUDGET_MS)
  const bounded = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  const outcomes = await Promise.all(
    downloadable.map(({ item, name }) =>
      fetchAndStore(adapter, item, name, storeFile, releaseFile, bounded)
    )
  )
  if (options.signal?.aborted) {
    await Promise.all(
      outcomes.flatMap((out) =>
        out.kind === 'saved' && releaseFile ? [releaseFile(out.path)] : []
      )
    )
    return {
      promptLines: [],
      inlineImagePaths: [],
      storedPaths: [],
      promptLinePaths: [],
      notice: null
    }
  }

  const promptLines: string[] = []
  const inlineImagePaths: string[] = []
  const storedPaths: string[] = []
  const promptLinePaths: (string | undefined)[] = []
  for (let i = 0; i < downloadable.length; i += 1) {
    const { item, name } = downloadable[i]!
    const out = outcomes[i]!
    if (out.kind === 'failed') {
      const copy = FAILURE_COPY[out.reason]
      notices.add(copy.notice(name))
      promptLines.push(
        `[file: ${formatAbout(name, item.mimeType, out.size)}, not attached: ${copy.reason}]`
      )
      promptLinePaths.push(undefined)
      continue
    }
    storedPaths.push(out.path)
    promptLinePaths.push(out.path)
    const inline =
      out.sig !== null && out.size <= limits.maxImageBytes && out.size <= remainingInlineBytes
    if (inline) {
      remainingInlineBytes -= out.size
      inlineImagePaths.push(out.path)
    }
    const mime =
      out.sig?.mimeType ??
      (item.kind === 'image'
        ? 'application/octet-stream'
        : (item.mimeType ?? 'application/octet-stream'))
    promptLines.push(
      `[${inline ? 'image' : 'file'}: ${formatAbout(out.fileName, mime, out.size)}, saved at ${out.path}]`
    )
  }
  return {
    promptLines,
    inlineImagePaths,
    storedPaths,
    promptLinePaths,
    notice: notices.size > 0 ? [...notices].join('\n') : null
  }
}

export const formatInboundPromptWithAttachments = (
  parts: readonly (string | undefined)[],
  promptLines: readonly string[]
): string => [...parts, promptLines.join('\n')].filter(Boolean).join('\n\n').trim()
