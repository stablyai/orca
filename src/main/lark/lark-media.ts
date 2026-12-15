import { basename } from 'node:path'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { FetchResponseBodyTooLargeError } from '../../shared/network/fetch-response-body'
import {
  imageExtension,
  MAX_ASKER_IMAGES,
  MAX_ASKER_IMAGE_BYTES
} from '../external-conversations/connector-asker-images'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import {
  isLarkPermissionPendingError,
  LarkApiError,
  type LarkRequestGuard
} from './lark-http-transport'
import { resources, getQuotedMessage, type Resource } from './lark-message-resources'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRouterDeps } from './lark-router-types'
import type { LarkInboundMessageEvent } from './lark-ws-events'
import { composePrompt, forgetSavedImages, type LarkPrompt, type Saved } from './lark-saved-images'

const slots = new PrioritySemaphore(4)
const QUOTED_DENIED =
  'Skipped the quoted attachment. Only the owner or invited people can supply files.'
const TIMEOUT = 'Timed out waiting for an attachment. Please resend it.'
const QUOTE_LOOKUP_MS = 20_000
const PREPARE_MS = 60_000
const STORAGE = 'Could not save an attachment on the connector host. Check chat storage and retry.'

// One deadline includes the FIFO wait, auth retries, host startup and disk writes.
async function withSlot<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  const release = await slots.acquire(0, signal)
  const aborted = Promise.withResolvers<never>()
  const cancel = () => aborted.reject(signal.reason)
  try {
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once: true })
    return await Promise.race([work(), aborted.promise])
  } finally {
    signal.removeEventListener('abort', cancel)
    release()
  }
}

function downloadError(error: unknown): string {
  if (
    error instanceof FetchResponseBodyTooLargeError ||
    (error instanceof LarkApiError && error.code === 234037)
  ) {
    return 'Skipped an attachment over 20 MiB. Send a smaller file.'
  }
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) {
    return TIMEOUT
  }
  if (
    isLarkPermissionPendingError(error) ||
    (error instanceof LarkApiError && error.httpStatus === 403)
  ) {
    return 'Could not read an attachment. Check message access (im:message:readonly) and retry.'
  }
  return 'Could not download an attachment. Please resend it.'
}

export type PreparedLarkMessage = LarkPrompt & {
  /** Drops quoted files whose author lost access since preparation; null when nothing is left. */
  recheckQuotes?: () => LarkPrompt | null
}

async function saveResource(
  client: LarkRestClient,
  file: Resource,
  fileKey: string,
  guard: LarkRequestGuard,
  ensureChat: LarkRouterDeps['ensureChat']
): Promise<Saved | string> {
  if (!guard.authorized()) {
    return QUOTED_DENIED
  }
  if (!getAgentSessionAttachmentStore()) {
    try {
      await ensureChat?.()
    } catch {
      return STORAGE
    }
  }
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    return STORAGE
  }
  guard.signal.throwIfAborted()
  if (!guard.authorized()) {
    return QUOTED_DENIED
  }
  const { messageId, type, author } = file
  const { bytes } = await client.downloadMessageResource({ messageId, fileKey, type, guard })
  if (!bytes.length) {
    return 'Skipped an empty attachment. Send a non-empty file.'
  }
  const extension = type === 'image' ? imageExtension(bytes) : null
  const name = extension ? `image${extension}` : file.name.replace(/[\u2028\u2029[\]]/g, '_')
  guard.signal.throwIfAborted()
  if (!guard.authorized()) {
    return QUOTED_DENIED
  }
  const path = await store.storeFile(name, bytes).catch(() => null)
  if (!path) {
    return STORAGE
  }
  const inline = extension && bytes.length <= MAX_ASKER_IMAGE_BYTES
  const saved: Saved = {
    author,
    line: `[${author ? 'quoted ' : ''}${inline ? 'image' : 'file'}: ${basename(path)} (${bytes.length} bytes), saved at ${path}]`
  }
  if (inline) {
    saved.image = { path, size: bytes.length }
  } else if (type === 'image') {
    saved.notice = extension
      ? 'Image over 10 MiB. Saved as a file instead.'
      : 'Unsupported image format. Saved as a file instead.'
  }
  return saved
}

export async function prepareLarkMessage({
  event,
  text,
  client,
  parentId,
  authorized,
  notify,
  ensureChat,
  signal
}: {
  event: LarkInboundMessageEvent
  text: string | null
  client: LarkRestClient | null
  parentId?: string
  authorized: (sender: string) => boolean
  notify: (text: string, cooldown: boolean) => void
  ensureChat: LarkRouterDeps['ensureChat']
  signal: AbortSignal
}): Promise<PreparedLarkMessage | null> {
  const files = resources(event.messageId, event.msgType, event.content)
  if (!files.length && !parentId && text !== null) {
    return { text }
  }
  // An optional quote lookup gets its own budget so it cannot starve the message's own files.
  const lookup = AbortSignal.any([signal, AbortSignal.timeout(QUOTE_LOOKUP_MS)])
  const askerAllowed = () => authorized(event.senderOpenId)
  const notices = new Set<string>()
  const saved: Saved[] = []
  const isDM = event.chatType === 'p2p'
  const lookupFailed =
    'Could not check the quoted message. Check group message access or send the file in a DM.'
  const unsupported =
    'Cannot read this attachment. Send an image, file, audio or video. Stickers are unsupported.'
  // A DM thread can name its root as the parent of every follow-up.
  const skipThreadRoot = isDM && (!event.rootId || event.rootId === parentId)
  if (parentId && !(skipThreadRoot && event.threadId) && askerAllowed()) {
    const target = { messageId: parentId, chatId: event.chatId, skipThreadRoot }
    const parent = client
      ? await withSlot(lookup, () =>
          getQuotedMessage(client, target, {
            signal: lookup,
            authorized: askerAllowed
          })
        ).catch(() => null)
      : null
    if (!parent || typeof parent === 'string') {
      if (!isDM) {
        notices.add(lookup.aborted ? TIMEOUT : lookupFailed)
      } else if (parent === 'mismatch') {
        notices.add('Could not verify the quoted message.')
      } else if (parent === 'unavailable') {
        notices.add(
          'The quoted attachment is unavailable. If you sent it, please send it again here.'
        )
      }
    } else {
      const quoted = resources(parentId, parent.msgType, parent.content)
      const author = parent.senderOpenId
      if (
        quoted.length &&
        (!author || !authorized(author) || (isDM && author !== event.senderOpenId))
      ) {
        notices.add(
          !isDM
            ? QUOTED_DENIED
            : parent.fromApp
              ? 'I cannot open quoted files sent by a bot. Please send the file again here.'
              : 'Only attachments you sent in this chat can be quoted.'
        )
      } else {
        files.push(...quoted.map((file) => ({ ...file, author })))
      }
    }
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(PREPARE_MS)])
  if (files.length > MAX_ASKER_IMAGES) {
    const skippedQuote = isDM && files.slice(MAX_ASKER_IMAGES).some((file) => file.author)
    notices.add(
      skippedQuote
        ? `Only the first ${MAX_ASKER_IMAGES} attachments can be read. Quoted attachments beyond that limit were skipped.`
        : `Only the first ${MAX_ASKER_IMAGES} attachments can be read. Send the rest separately.`
    )
  }
  for (const file of files.slice(0, MAX_ASKER_IMAGES)) {
    if (!askerAllowed()) {
      return null
    }
    if (deadline.aborted) {
      notices.add(TIMEOUT)
      break
    }
    const { fileKey, author } = file
    if (!fileKey || !/^[\w-]+$/.test(fileKey)) {
      notices.add(unsupported)
      continue
    }
    if (!client) {
      notices.add('No connection. Please resend the attachment.')
      continue
    }
    const guard = {
      signal: deadline,
      authorized: () => askerAllowed() && (!author || authorized(author))
    }
    const result = await withSlot(deadline, () =>
      saveResource(client, file, fileKey, guard, ensureChat)
    ).catch((error: unknown) => (deadline.aborted ? TIMEOUT : downloadError(error)))
    if (author && !authorized(author)) {
      notices.add(QUOTED_DENIED)
    } else if (typeof result === 'string') {
      notices.add(result)
    } else {
      saved.push(result)
    }
  }
  if (!askerAllowed()) {
    return null
  }
  const kept: Saved[] = []
  for (const item of saved) {
    if (item.author && !authorized(item.author)) {
      notices.add(QUOTED_DENIED)
      continue
    }
    kept.push(item)
    if (item.notice) {
      notices.add(item.notice)
    }
  }
  if (text === null && !files.length && !notices.size) {
    notices.add(unsupported)
  }
  const emptyReply = isDM && parentId && !text && !kept.length
  if (emptyReply && !notices.size) {
    notify('Please add a question or attach a file to your reply.', true)
    return null
  }
  if (notices.size) {
    notify(
      [...notices].join(' '),
      !emptyReply && [...notices].every((n) => n === unsupported || n === lookupFailed)
    )
  }
  if (!kept.length && !text) {
    return null
  }
  const prepared = composePrompt(text, kept)
  if (!kept.some((item) => item.author)) {
    return prepared
  }
  const recheckQuotes = () => {
    const still = kept.filter((item) => !item.author || authorized(item.author))
    if (still.length === kept.length) {
      return prepared
    }
    forgetSavedImages(prepared.messageRef)
    notify(QUOTED_DENIED, false)
    return still.length || text ? composePrompt(text, still) : null
  }
  return { ...prepared, recheckQuotes }
}
