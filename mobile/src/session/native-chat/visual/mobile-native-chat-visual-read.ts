import { useMemo } from 'react'
import * as z from 'zod'
import { NATIVE_CHAT_VISUAL_MAX_BYTES } from '../../../../../src/shared/native-chat/visuals/native-chat-visual-directive'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import { isMobileMethodUnavailableError } from '../../../transport/rpc/mobile-method-unavailable'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { translate } from '../../../i18n/mobile-i18n'
import type { NativeChatVisualImageCall } from '../../../../../src/shared/native-chat/visuals/native-chat-visual-image-loading'
import { createNativeChatVisualShownPages } from '../../../../../src/shared/native-chat/visuals/native-chat-visual-shown-pages'

export type MobileNativeChatVisualSource = {
  client: RpcClient
  sessionId: string
}

/** A session's visual reads; one identity while its client and session stay. */
export function useMobileNativeChatVisualSource(
  client: RpcClient | null,
  sessionId: string | null
): MobileNativeChatVisualSource | null {
  return useMemo(() => (client && sessionId ? { client, sessionId } : null), [client, sessionId])
}

export type MobileNativeChatVisualRead =
  | { kind: 'ready'; html: string; revision: string; hasLocalImages: boolean }
  // Definitive refusal, including unsupported hosts; discard stale cached content.
  | { kind: 'refused' }
  // No file verdict from this failure; retry may succeed.
  | { kind: 'unreachable' }

type RawMobileNativeChatVisualRead =
  | { kind: 'ready'; html: string; revision: string }
  | { kind: 'refused' }
  | { kind: 'unreachable' }

const Revision = z.string().regex(/^[0-9a-f]{16,64}$/)

const visualReadReplySchema = z.union([
  z.object({
    ok: z.literal(true),
    revision: Revision,
    html: z.string().max(NATIVE_CHAT_VISUAL_MAX_BYTES)
  }),
  z.object({ ok: z.literal(true), revision: Revision, unchanged: z.literal(true) }),
  // A newer host's error code still reads as a refusal.
  z.object({ ok: z.literal(false), error: z.string() })
])

const nativeChatVisualRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentSession.read-visual',
    method: 'agentSession.readVisual',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('native-chat-visual', visualReadReplySchema)
  })
)

const visualImageReplySchema = z.union([
  z.object({
    ok: z.literal(true),
    revision: Revision,
    mimeType: z.string(),
    sizeBytes: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    base64: z.string()
  }),
  z.object({ ok: z.literal(true), revision: Revision, unchanged: z.literal(true) }),
  z.object({ ok: z.literal(false), error: z.string() })
])

const nativeChatVisualImageRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentSession.read-visual-image',
    method: 'agentSession.readVisualImage',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('native-chat-visual-image', visualImageReplySchema)
  })
)

const READ_TIMEOUT_MS = 15_000
// Each entry is at most 512 KiB of UTF-8; the character bound is what caps memory.
const MAX_CACHE_ENTRIES = 16
const MAX_CACHE_CHARS = 4 * 1024 * 1024

// A phone holds each image as a data URI string; room for one full page of images.
const MAX_SHOWN_CHARS = 24 * 1024 * 1024

type CachedVisual = { html: string; revision: string }
type ReadyRawVisual = Extract<RawMobileNativeChatVisualRead, { kind: 'ready' }>

// Raw pages as the host sent them, for revalidation; `shown` adds the image reads each last showed.
const cache = new Map<string, CachedVisual>()
const shown = createNativeChatVisualShownPages<ReadyRawVisual>(MAX_SHOWN_CHARS, () => ({
  not_found: translate('chat.nativeChatVisual.imageNotFound', 'Image not found'),
  not_an_image: translate('chat.nativeChatVisual.imageNotAnImage', 'Not an image file'),
  too_large: translate('chat.nativeChatVisual.imageTooLarge', 'Image too large'),
  unavailable: translate('chat.nativeChatVisual.imageUnavailable', 'Image unavailable')
}))
const inFlight = new Map<string, Promise<MobileNativeChatVisualRead>>()

// Key by paired client so colliding session ids on different hosts cannot share visuals.
const clientKeys = new WeakMap<RpcClient, number>()
let nextClientKey = 0

function cacheKey(source: MobileNativeChatVisualSource, file: string): string {
  let clientKey = clientKeys.get(source.client)
  if (clientKey === undefined) {
    nextClientKey += 1
    clientKey = nextClientKey
    clientKeys.set(source.client, clientKey)
  }
  return JSON.stringify([clientKey, source.sessionId, file])
}

function remember(key: string, entry: CachedVisual): void {
  cache.delete(key)
  cache.set(key, entry)
  let chars = 0
  for (const value of cache.values()) {
    chars += value.html.length
  }
  for (const [oldKey, value] of cache) {
    if (cache.size <= MAX_CACHE_ENTRIES && chars <= MAX_CACHE_CHARS) {
      break
    }
    if (oldKey === key) {
      continue
    }
    cache.delete(oldKey)
    chars -= value.html.length
  }
}

export function cachedMobileNativeChatVisual(
  source: MobileNativeChatVisualSource,
  file: string
): { html: string; revision: string; hasLocalImages: boolean } | null {
  return shown.peek(cacheKey(source, file))
}

function imageCall(source: MobileNativeChatVisualSource): NativeChatVisualImageCall {
  return async (params) => {
    let response
    try {
      response = await nativeChatVisualImageRead.request(
        source.client,
        { sessionId: source.sessionId, ...params },
        { timeoutMs: READ_TIMEOUT_MS, budgetSpansConnect: true }
      )
    } catch {
      return 'unreachable'
    }
    // Older strict hosts cannot promise literal ampersands; only this image is unavailable.
    if (
      !response.ok &&
      params.literalAmpersands === true &&
      response.error.code === 'invalid_argument'
    ) {
      return { ok: false, error: 'unsupported_source' }
    }
    if (
      !response.ok &&
      isMobileMethodUnavailableError(response.error.code, response.error.message)
    ) {
      return 'unsupported'
    }
    return nativeChatVisualImageRead.interpret(response) ?? 'unreachable'
  }
}

async function inlineImages(
  source: MobileNativeChatVisualSource,
  key: string,
  read: RawMobileNativeChatVisualRead
): Promise<MobileNativeChatVisualRead> {
  if (read.kind !== 'ready') {
    if (read.kind === 'refused') {
      shown.forget(key)
    }
    return read
  }
  const shownPage = await shown.inline(key, cacheKey(source, ''), read, imageCall(source))
  return shownPage === 'abandoned' ? { kind: 'unreachable' } : shownPage
}

async function readOnce(
  source: MobileNativeChatVisualSource,
  file: string,
  key: string
): Promise<RawMobileNativeChatVisualRead> {
  const known = cache.get(key)
  let response
  try {
    response = await nativeChatVisualRead.request(
      source.client,
      {
        sessionId: source.sessionId,
        file,
        ...(known ? { knownRevision: known.revision } : {})
      },
      { timeoutMs: READ_TIMEOUT_MS, budgetSpansConnect: true }
    )
  } catch {
    return { kind: 'unreachable' }
  }
  if (!response.ok && isMobileMethodUnavailableError(response.error.code, response.error.message)) {
    // An older host (its mobile allowlist answers `forbidden`): asking again will not help.
    return { kind: 'refused' }
  }
  const reply = nativeChatVisualRead.interpret(response)
  if (reply === null) {
    // An unreadable/error reply proves nothing about the file.
    return { kind: 'unreachable' }
  }
  if (!reply.ok) {
    // A host refusal invalidates the cached bytes.
    cache.delete(key)
    return { kind: 'refused' }
  }
  if ('html' in reply) {
    remember(key, { html: reply.html, revision: reply.revision })
    return { kind: 'ready', html: reply.html, revision: reply.revision }
  }
  // An unchanged reply must name the cached revision we sent; any other revision is inconsistent.
  if (known && known.revision === reply.revision) {
    remember(key, known)
    return { kind: 'ready', html: known.html, revision: known.revision }
  }
  cache.delete(key)
  return { kind: 'unreachable' }
}

export function readMobileNativeChatVisual(
  source: MobileNativeChatVisualSource,
  file: string,
  signal?: AbortSignal
): Promise<MobileNativeChatVisualRead> {
  const key = cacheKey(source, file)
  return shown.join(key, signal, () => joinRead(source, file, key))
}

function joinRead(
  source: MobileNativeChatVisualSource,
  file: string,
  key: string
): Promise<MobileNativeChatVisualRead> {
  const pending = inFlight.get(key)
  if (pending) {
    return pending
  }
  const read = readOnce(source, file, key)
    .then((visual) => inlineImages(source, key, visual))
    .finally(() => {
      inFlight.delete(key)
    })
  inFlight.set(key, read)
  return read
}
