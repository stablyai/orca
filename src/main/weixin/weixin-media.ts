// Inbound Weixin media: which items carry a file, how to fetch and decrypt one, and the readable
// lines a turn reads: a saved path per attachment, a plain sentence for anything that failed.
import { basename } from 'node:path'
import { MAX_ASKER_IMAGES, imageExtension } from '../external-conversations/connector-asker-images'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { WeixinCdnMediaRef, WeixinMessage } from './weixin-api-types'
import { rememberWeixinImage } from './weixin-asker-images'
import {
  WeixinCdnError,
  decodeWeixinAesKey,
  decryptWeixinMedia,
  fetchWeixinCdnBytes,
  weixinCdnDownloadUrl
} from './weixin-cdn'
import {
  scanWeixinMedia,
  type WeixinInboundMedia,
  type WeixinMediaScan
} from './weixin-inbound-items'

export type { WeixinInboundMedia, WeixinMediaKind } from './weixin-inbound-items'

const MIB = 1024 * 1024
export const MAX_INBOUND_FILE_BYTES = 20 * MIB
/** One message's attachments share a budget, so four files cannot all arrive at the per-file maximum. */
export const MAX_INBOUND_TOTAL_BYTES = 2 * MAX_INBOUND_FILE_BYTES
/** One message's attachments are read in order, and the whole message has one deadline. */
const MESSAGE_DEADLINE_MS = 30_000

export const WEIXIN_MEDIA_NOTICES = {
  oversize: 'Skipped an attachment over 20 MiB. Send a smaller file.',
  total: `Attachments over ${MAX_INBOUND_TOTAL_BYTES / MIB} MiB in total are skipped. Send fewer or smaller files.`,
  count: `Only the first ${MAX_ASKER_IMAGES} attachments can be read. Send the rest separately.`,
  empty: 'Skipped an empty attachment. Send a non-empty file.',
  noRef: 'WeChat sent this attachment without a download reference. Please resend it.',
  noKey: 'WeChat sent this attachment without its decryption key. Please resend it.',
  undownloadable: 'Could not download this attachment from WeChat. Please resend it.',
  undecryptable: 'Could not decrypt this attachment from WeChat. Please resend it.',
  storage: 'Could not save an attachment on the connector host. Check chat storage and retry.',
  timeout: 'Timed out waiting for this attachment. Please resend it.',
  voiceNoTranscript:
    'Received a voice message, but WeChat sent no transcript, so it cannot be read here.',
  malformed: 'WeChat sent an attachment in a shape Orca could not read. Please resend it.'
} as const

export type WeixinAttachmentSink = {
  storeFile(name: string, bytes: Buffer): Promise<string>
}

export type WeixinMediaDeps = {
  /** A deployment's own official CDN base; the protocol default otherwise. */
  cdnBaseUrl?: string
  /** Test seam: accept the offline fake CDN's loopback base. */
  allowLoopbackCdn?: boolean
  fetchFn?: typeof fetch
  /** Where a chat's files live; the host's attachment store when not given. */
  store?: () => WeixinAttachmentSink | null
  /** The conversation this message belongs to, so only its own files become its turn's images. */
  conversation?: string
  signal?: AbortSignal
}

export type WeixinMediaPrepared = {
  /** A voice transcript, which reads as part of what the person said. Never a file path. */
  content: string[]
  /** The `saved at` lines, always last in the turn body: the turn reads its list from the end. */
  saved: string[]
  notices: string[]
  /** Items whose shape could not be read, for diagnostics; they are also in `notices`. */
  rejected: number
}

type Plan = {
  ref: WeixinCdnMediaRef
  key: Buffer | null
  name: string
  declared?: number
  /** A file's `len` is plaintext; an image's or video's size is the ciphertext's. */
  declaredIsCiphertext: boolean
  image: boolean
}

function declaredBytes(value: unknown): number | undefined {
  const size = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(size) && size > 0 ? Math.floor(size) : undefined
}

/** A name safe in one line of a turn body, and never one that escapes its own folder. */
function safeFileName(name: unknown, fallback: string): string {
  const cleaned = (typeof name === 'string' ? name : '')
    // oxlint-disable-next-line no-control-regex -- stripping control bytes is the point.
    .replace(/[\u0000-\u001f\u007f\u2028\u2029[\]\\/]/g, '_')
    .replace(/^[.\s]+/, '')
    .trim()
  return cleaned.slice(0, 100) || fallback
}

function planFor(media: WeixinInboundMedia, id: string): Plan | string {
  const { item, kind } = media
  if (kind === 'image') {
    const ref = item.image_item?.media
    if (!ref) {
      return WEIXIN_MEDIA_NOTICES.noRef
    }
    // A hex `aeskey` on the image takes precedence; a dirty one falls back to `media.aes_key`.
    // With neither, the bytes the CDN serves are already plaintext.
    const key = decodeWeixinAesKey(item.image_item?.aeskey) ?? decodeWeixinAesKey(ref.aes_key)
    return {
      ref,
      key,
      name: `weixin-image-${id}`,
      declared: declaredBytes(item.image_item?.mid_size),
      declaredIsCiphertext: true,
      image: true
    }
  }
  const ref = kind === 'file' ? item.file_item?.media : item.video_item?.media
  const key = decodeWeixinAesKey(ref?.aes_key)
  if (!ref) {
    return WEIXIN_MEDIA_NOTICES.noRef
  }
  if (!key) {
    return WEIXIN_MEDIA_NOTICES.noKey
  }
  if (kind === 'file') {
    return {
      ref,
      key,
      name: safeFileName(item.file_item?.file_name, `weixin-file-${id}.bin`),
      declared: declaredBytes(item.file_item?.len),
      declaredIsCiphertext: false,
      image: false
    }
  }
  return {
    ref,
    key,
    name: `weixin-video-${id}.mp4`,
    declared: declaredBytes(item.video_item?.video_size),
    declaredIsCiphertext: true,
    image: false
  }
}

/** The plaintext of one item, or the sentence that says why it was not read. */
async function download(
  plan: Plan,
  limit: { bytes: number; signal: AbortSignal },
  cdn: WeixinMediaDeps
): Promise<Buffer | string> {
  const url = weixinCdnDownloadUrl(plan.ref, {
    ...(cdn.cdnBaseUrl ? { cdnBaseUrl: cdn.cdnBaseUrl } : {}),
    ...(cdn.allowLoopbackCdn ? { allowLoopback: true } : {})
  })
  if (!url) {
    return WEIXIN_MEDIA_NOTICES.noRef
  }
  let body: Buffer
  try {
    body = await fetchWeixinCdnBytes(url, {
      signal: limit.signal,
      // Padding can only make the ciphertext longer than the plaintext it carries.
      maxBytes: plan.key ? limit.bytes + 16 : limit.bytes,
      ...(cdn.fetchFn ? { fetchFn: cdn.fetchFn } : {})
    })
  } catch (error) {
    return error instanceof WeixinCdnError && error.kind === 'too_large'
      ? WEIXIN_MEDIA_NOTICES.oversize
      : WEIXIN_MEDIA_NOTICES.undownloadable
  }
  let bytes = body
  if (plan.key) {
    try {
      bytes = decryptWeixinMedia(body, plan.key)
    } catch {
      return WEIXIN_MEDIA_NOTICES.undecryptable
    }
  }
  if (!bytes.length) {
    return WEIXIN_MEDIA_NOTICES.empty
  }
  return bytes.length > limit.bytes ? WEIXIN_MEDIA_NOTICES.oversize : bytes
}

/** Reads every attachment of one message within the per-file, per-message and per-turn caps. */
export async function prepareWeixinMedia(
  message: WeixinMessage,
  deps: WeixinMediaDeps = {}
): Promise<WeixinMediaPrepared> {
  const scan: WeixinMediaScan = scanWeixinMedia(message)
  const content: string[] = []
  const saved: string[] = []
  const notices = new Set<string>()
  if (scan.rejected > 0) {
    notices.add(WEIXIN_MEDIA_NOTICES.malformed)
  }
  const items = scan.items
  if (!items.length) {
    return { content, saved, notices: [...notices], rejected: scan.rejected }
  }
  const deadline = deps.signal
    ? AbortSignal.any([deps.signal, AbortSignal.timeout(MESSAGE_DEADLINE_MS)])
    : AbortSignal.timeout(MESSAGE_DEADLINE_MS)
  const store = deps.store?.() ?? getAgentSessionAttachmentStore()
  const messageId = message.message_id ?? message.client_id ?? 'msg'
  if (items.length > MAX_ASKER_IMAGES) {
    notices.add(WEIXIN_MEDIA_NOTICES.count)
  }
  let used = 0
  for (const media of items.slice(0, MAX_ASKER_IMAGES)) {
    if (media.kind === 'voice') {
      const transcript = media.item.voice_item?.text
      if (typeof transcript === 'string' && transcript.trim()) {
        content.push('[voice message, transcript from WeChat]', transcript.trim())
      } else {
        // WeChat made no transcript, and Orca cannot decode the SILK audio itself.
        notices.add(WEIXIN_MEDIA_NOTICES.voiceNoTranscript)
      }
      continue
    }
    const remaining = MAX_INBOUND_TOTAL_BYTES - used
    if (remaining <= 0) {
      notices.add(WEIXIN_MEDIA_NOTICES.total)
      break
    }
    let plan: Plan | string
    try {
      plan = planFor(media, `${messageId}-${media.index}`)
    } catch {
      // An item the wire made unreadable must not fail the message: say so and go on.
      notices.add(WEIXIN_MEDIA_NOTICES.malformed)
      continue
    }
    if (typeof plan === 'string') {
      notices.add(plan)
      continue
    }
    const room = Math.min(MAX_INBOUND_FILE_BYTES, remaining)
    // Padding can only make a ciphertext longer than the plaintext it carries.
    const slack = plan.key && plan.declaredIsCiphertext ? 16 : 0
    if (plan.declared !== undefined && plan.declared > room + slack) {
      notices.add(
        plan.declared > MAX_INBOUND_FILE_BYTES + slack
          ? WEIXIN_MEDIA_NOTICES.oversize
          : WEIXIN_MEDIA_NOTICES.total
      )
      continue
    }
    const outcome = await download(plan, { bytes: room, signal: deadline }, deps).catch(() =>
      deadline.aborted ? WEIXIN_MEDIA_NOTICES.timeout : WEIXIN_MEDIA_NOTICES.undownloadable
    )
    if (deadline.aborted) {
      notices.add(WEIXIN_MEDIA_NOTICES.timeout)
      break
    }
    if (typeof outcome === 'string') {
      notices.add(outcome)
      continue
    }
    used += outcome.length
    if (!store) {
      notices.add(WEIXIN_MEDIA_NOTICES.storage)
      continue
    }
    const extension = plan.image ? imageExtension(outcome) : null
    const name = plan.image ? `${plan.name}${extension ?? '.bin'}` : plan.name
    const path = await store.storeFile(name, outcome).catch(() => null)
    if (!path) {
      notices.add(WEIXIN_MEDIA_NOTICES.storage)
      continue
    }
    if (extension) {
      rememberWeixinImage(deps.conversation ?? '', path)
    }
    const kind = extension ? 'image' : 'file'
    // Collected apart from `content`, so every `saved at` line ends up after it.
    saved.push(`[${kind}: ${basename(path)} (${outcome.length} bytes), saved at ${path}]`)
  }
  return { content, saved, notices: [...notices], rejected: scan.rejected }
}

/** The prompt a turn reads: the person's words, what failed, a transcript, then the saved files. */
export function weixinPrompt(text: string, prepared: WeixinMediaPrepared): string {
  return [text, prepared.notices.join('\n'), prepared.content.join('\n'), prepared.saved.join('\n')]
    .filter(Boolean)
    .join('\n\n')
}
