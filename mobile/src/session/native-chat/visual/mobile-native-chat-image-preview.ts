import { buildImageDataUri } from '#shared/file-preview/image-data-uri'
import { isAgentSessionAttachmentStorePath } from '#shared/agent-session/agent-session-attachments'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { hostConnectionEpoch } from '../../../query/host-status-query'
import { filePreviewImageSchema } from '../../../files/preview/file-preview-reply-schema'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { readAttachmentBase64InRanges } from '#shared/agent-session/agent-session-attachment-paged-read'
import { IMAGE_FILE_MIME_TYPES } from '#shared/file-preview/image-mime-types'
import { filePreviewExtension } from '#shared/file-preview/file-preview-kind'
import { createMobileChatAttachmentReader } from '../../../files/attachments/mobile-chat-attachment-read'

// Accept device-loadable URI schemes only; a bare host/SSH path must remain a text placeholder.
const RENDERABLE_IMAGE_URI = /^(file:|data:|https?:|content:|blob:)/i

export function isRenderableImageUri(uri: string | undefined): uri is string {
  return typeof uri === 'string' && RENDERABLE_IMAGE_URI.test(uri)
}

const storedImageRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-session-attachment.read-image',
    method: 'agentSessionAttachment.read',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('chat-attachment-image', filePreviewImageSchema)
  })
)

const hostImageRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.read-chat-image',
    method: 'files.readChatImage',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('chat-host-image', filePreviewImageSchema)
  })
)

/** The chat's host and workspace: store paths read from the attachment store, other host paths under desktop's chat-image rule. */
export type MobileNativeChatImageSource = {
  client: RpcClient
  worktreeId: string
}

// A phone holds the whole image as a data URI string, so it pages fewer bytes than a desktop does.
const PAGED_IMAGE_MAX_BYTES = 10 * 1024 * 1024

// Each reply can be megabytes; a burst over a slow link overflows the host's outbound queue, which drops the socket.
const hostImageReads = new PrioritySemaphore(2)

// One host read at a time per slot; throws when aborted so a caller never runs without one.
async function withImageReadSlot<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  const release = await hostImageReads.acquire(0, signal)
  try {
    signal.throwIfAborted()
    return await read()
  } finally {
    release()
  }
}

export const CHAT_IMAGE_TOO_LARGE = Symbol('too large for one reply')
type ChatImageRead = string | null | typeof CHAT_IMAGE_TOO_LARGE

const MAX_CACHED_CHAT_IMAGES = 40
const MAX_CACHED_CHAT_IMAGE_CHARS = 24 * 1024 * 1024

type InFlightImageRead = {
  promise: Promise<ChatImageRead>
  controller: AbortController
  waiters: number
}

type ClientImageCache = {
  entries: Map<string, string>
  chars: number
  inFlight: Map<string, InFlightImageRead>
}

// Per-client bounded LRU (for immutable attachment-store paths) + ref-counted in-flight dedup
// avoids re-downloading multi-MB stored images across FlatList recycling without serving stale mutable files.
const chatImageCacheByClient = new WeakMap<RpcClient, ClientImageCache>()

function cacheForClient(client: RpcClient): ClientImageCache {
  let cache = chatImageCacheByClient.get(client)
  if (!cache) {
    cache = { entries: new Map(), chars: 0, inFlight: new Map() }
    chatImageCacheByClient.set(client, cache)
  }
  return cache
}

function readCachedChatImage(cache: ClientImageCache, key: string): string | undefined {
  const cached = cache.entries.get(key)
  if (cached === undefined) {
    return undefined
  }
  cache.entries.delete(key)
  cache.entries.set(key, cached)
  return cached
}

function writeCachedChatImage(cache: ClientImageCache, key: string, uri: string): void {
  if (uri.length > MAX_CACHED_CHAT_IMAGE_CHARS / 2) {
    return
  }
  const existing = cache.entries.get(key)
  if (existing !== undefined) {
    cache.chars -= existing.length
    cache.entries.delete(key)
  }
  cache.entries.set(key, uri)
  cache.chars += uri.length
  while (cache.entries.size > MAX_CACHED_CHAT_IMAGES || cache.chars > MAX_CACHED_CHAT_IMAGE_CHARS) {
    const oldestKey = cache.entries.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    const oldestValue = cache.entries.get(oldestKey)
    cache.entries.delete(oldestKey)
    if (oldestValue !== undefined) {
      cache.chars -= oldestValue.length
    }
  }
}

// Null on any failure, including older hosts that refuse these methods to phones: the row keeps its placeholder.
export function readHostChatImage(
  source: MobileNativeChatImageSource,
  path: string,
  signal: AbortSignal
): Promise<string | null>
export function readHostChatImage(
  source: MobileNativeChatImageSource,
  path: string,
  signal: AbortSignal,
  options: { pageOversized: boolean }
): Promise<ChatImageRead>
export async function readHostChatImage(
  source: MobileNativeChatImageSource,
  path: string,
  signal: AbortSignal,
  { pageOversized }: { pageOversized: boolean } = { pageOversized: true }
): Promise<ChatImageRead> {
  if (signal.aborted) {
    return null
  }
  const immutable = isAgentSessionAttachmentStorePath(path)
  const cache = cacheForClient(source.client)
  const cacheKey = `${source.worktreeId}\0${path}`
  if (immutable) {
    const cached = readCachedChatImage(cache, cacheKey)
    if (cached !== undefined) {
      return cached
    }
  }
  const refuseOversized = !immutable && !pageOversized
  // A paging caller must not join a read that gives up on size.
  const inFlightKey = refuseOversized ? `${cacheKey}\0refuse-oversized` : cacheKey
  let entry = cache.inFlight.get(inFlightKey)
  if (!entry || entry.controller.signal.aborted) {
    const controller = new AbortController()
    const sharedSignal = controller.signal
    const promise = (async (): Promise<ChatImageRead> => {
      const { client, worktreeId } = source
      try {
        const options = { timeoutMs: 15_000, budgetSpansConnect: true }
        const reply = await withImageReadSlot(sharedSignal, () =>
          immutable
            ? storedImageRead.request(client, { path }, options)
            : hostImageRead.request(client, { worktree: `id:${worktreeId}`, path }, options)
        )
        let uri: string | null
        if (!reply.ok && reply.error.message === 'file_too_large') {
          if (refuseOversized) {
            return CHAT_IMAGE_TOO_LARGE
          }
          uri = immutable
            ? await readStoredImageInRanges(client, path, sharedSignal)
            : await readHostImageInRanges(source, path, sharedSignal, reply._meta?.runtimeId)
        } else {
          const image = (immutable ? storedImageRead : hostImageRead).interpret(reply)
          uri =
            image?.isImage && image.content
              ? buildImageDataUri(image.mimeType, image.content)
              : null
        }
        if (immutable && uri !== null) {
          writeCachedChatImage(cache, cacheKey, uri)
        }
        return uri
      } catch {
        return null
      } finally {
        if (cache.inFlight.get(inFlightKey)?.controller === controller) {
          cache.inFlight.delete(inFlightKey)
        }
      }
    })()
    entry = { promise, controller, waiters: 0 }
    cache.inFlight.set(inFlightKey, entry)
  }
  const activeEntry = entry
  activeEntry.waiters += 1
  let released = false
  const releaseWaiter = (): void => {
    if (released) {
      return
    }
    released = true
    activeEntry.waiters -= 1
    if (activeEntry.waiters <= 0) {
      activeEntry.controller.abort()
    }
  }
  signal.addEventListener('abort', releaseWaiter, { once: true })
  try {
    const result = await activeEntry.promise
    return signal.aborted ? null : result
  } finally {
    signal.removeEventListener('abort', releaseWaiter)
    releaseWaiter()
  }
}

// Reuse the attachment pager for its size, snapshot and completeness checks. Each range yields its slot.
async function readHostImageInRanges(
  { client, worktreeId }: MobileNativeChatImageSource,
  path: string,
  signal: AbortSignal,
  runtimeId: string | undefined
): Promise<string | null> {
  let mimeType: string | undefined
  const epoch = hostConnectionEpoch(client)
  const assertCurrent = () => {
    if (client.getState() !== 'connected' || hostConnectionEpoch(client) !== epoch) {
      throw new Error('Connection changed while reading a chat image.')
    }
  }
  const content = await readAttachmentBase64InRanges(
    ({ path, ...range }) =>
      withImageReadSlot(signal, async () => {
        const reply = await hostImageRead.request(
          client,
          { worktree: `id:${worktreeId}`, path, range },
          {
            timeoutMs: 15_000,
            failWhenDisconnected: true,
            signal,
            beforeSend: assertCurrent
          }
        )
        assertCurrent()
        if (reply._meta?.runtimeId !== runtimeId) {
          throw new Error('Chat image host changed.')
        }
        const chunk = hostImageRead.interpret(reply)
        mimeType ??= chunk?.mimeType
        return chunk
      }),
    path,
    PAGED_IMAGE_MAX_BYTES
  )
  return content === null ? null : buildImageDataUri(mimeType, content)
}

/** A stored image too large for one reply, from hosts that read attachments in ranges; older hosts
 *  refuse in the reader and the row keeps its placeholder. Each range takes its own slot, so smaller
 *  images load between them. */
async function readStoredImageInRanges(
  client: RpcClient,
  path: string,
  signal: AbortSignal
): Promise<string | null> {
  const mimeType = IMAGE_FILE_MIME_TYPES[filePreviewExtension(path)]
  if (!mimeType) {
    return null
  }
  const read = createMobileChatAttachmentReader(client)
  const content = await readAttachmentBase64InRanges(
    (request) => withImageReadSlot(signal, () => read(request, signal)),
    path,
    PAGED_IMAGE_MAX_BYTES
  )
  return content === null ? null : buildImageDataUri(mimeType, content)
}
