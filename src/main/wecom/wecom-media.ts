// Inbound WeCom pictures: download, AES-256-CBC decrypt, then hand to the shared attachment pipeline.
import { createDecipheriv } from 'node:crypto'
import type { WeComInboundMessage } from '#shared/connector-bot-wecom-contract'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { mainSessionFetch } from '../network/main-session-fetch'
import {
  formatInboundPromptWithAttachments,
  InboundAttachmentError,
  resolveInboundAttachments,
  type PlatformAttachmentAdapter
} from '../external-conversations/connector-inbound-attachments'

/** WeCom's own hosts and its signed COS buckets (ww-aibot-img-...cos.ap-guangzhou.myqcloud.com). */
const WECOM_HOST = /(^|\.)(work\.weixin\.qq\.com|weixin\.qq\.com|qpic\.cn|wecom\.work)$/
const WECOM_COS_HOST = /^[\w-]*aibot[\w-]*\.cos\.[\w-]+\.myqcloud\.com$/

/** Only official media hosts: a callback must never turn the host into an arbitrary URL reader. */
export function wecomMediaUrl(value: string): URL | null {
  const url = URL.parse(value)
  if (
    url?.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    !(WECOM_HOST.test(url.hostname) || WECOM_COS_HOST.test(url.hostname))
  ) {
    return null
  }
  return url
}

/** Long-connection aeskey is a 32-byte key used directly; the SDK also accepts a base64 one. */
export function wecomMediaKey(aeskey: string): Buffer | null {
  const direct = Buffer.from(aeskey, 'utf8')
  if (direct.length === 32) {
    return direct
  }
  const decoded = Buffer.from(aeskey, 'base64')
  return decoded.length === 32 ? decoded : null
}

/** document 101463: 32-byte key, its first 16 bytes the IV, PKCS#7 to a multiple of 32 bytes. */
export function decryptWecomMedia(ciphertext: Buffer, aeskey: string): Buffer {
  if (ciphertext.length === 0 || ciphertext.length % 16 !== 0) {
    throw new InboundAttachmentError('failed')
  }
  const key = wecomMediaKey(aeskey)
  if (!key) {
    throw new InboundAttachmentError('failed')
  }
  try {
    const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16))
    decipher.setAutoPadding(false)
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    const pad = plain.at(-1) ?? 0
    if (pad < 1 || pad > 32 || pad > plain.length) {
      throw new Error('invalid padding')
    }
    for (let i = plain.length - pad; i < plain.length; i += 1) {
      if (plain[i] !== pad) {
        throw new Error('invalid padding')
      }
    }
    return plain.subarray(0, plain.length - pad)
  } catch {
    throw new InboundAttachmentError('failed')
  }
}

export type WeComMediaFetcher = (url: string, signal: AbortSignal) => Promise<Response>

const defaultFetcher: WeComMediaFetcher = (url, signal) =>
  mainSessionFetch(url, { redirect: 'error', signal })

/** The pictures on one callback, as the shared inbound-attachment pipeline lists them. */
export function wecomInboundAdapter(
  fetcher: WeComMediaFetcher = defaultFetcher
): PlatformAttachmentAdapter<WeComInboundMessage> {
  return {
    listAttachments: (message) =>
      message.media.map((item, index) => ({
        key: item.url,
        id: item.aeskey,
        name: `${item.kind}-${index + 1}`,
        kind: item.kind
      })),
    downloadAttachment: async (item, { maxBytes, signal }) => {
      if (!wecomMediaUrl(item.key) || !item.id) {
        console.warn('[wecom-media] refused: host or key is not an official WeCom one')
        throw new InboundAttachmentError('failed')
      }
      let response: Response
      try {
        response = await fetcher(item.key, signal)
      } catch (error) {
        // Never log the URL or the error's text: a fetch failure can name both.
        console.warn('[wecom-media] fetch failed', error instanceof Error ? error.name : 'unknown')
        throw new InboundAttachmentError('failed')
      }
      if (!response.ok || !response.body) {
        console.warn('[wecom-media] fetch refused with status', response.status)
        await cancelUnreadResponseBody(response)
        throw new InboundAttachmentError('failed')
      }
      const chunks: Uint8Array[] = []
      let size = 0
      for await (const chunk of response.body) {
        size += chunk.length
        if (size > maxBytes) {
          await response.body.cancel().catch(() => undefined)
          throw new InboundAttachmentError('too_large')
        }
        chunks.push(chunk)
      }
      try {
        return decryptWecomMedia(Buffer.concat(chunks), item.id)
      } catch {
        console.warn('[wecom-media] decrypt failed')
        throw new InboundAttachmentError('failed')
      }
    }
  }
}

type WecomPreparedInbound = {
  text: string
  images: string[]
  notice: string | null
  /** A picture was present but none reached the agent. */
  failed: boolean
}

/** Keeps the caption and any quoted words, and names the pictures the agent can read. */
export async function prepareWecomInbound(input: {
  message: WeComInboundMessage
  text: string
  fetcher?: WeComMediaFetcher
  ensureChat?: () => Promise<unknown> | undefined
  agent?: string
}): Promise<WecomPreparedInbound> {
  if (input.message.media.length === 0) {
    return {
      text: formatInboundPromptWithAttachments(
        [input.text, input.message.quoteText ?? undefined],
        []
      ),
      images: [],
      notice: null,
      failed: false
    }
  }
  const resolved = await resolveInboundAttachments(
    wecomInboundAdapter(input.fetcher),
    input.message,
    {
      ...(input.agent ? { agent: input.agent } : {}),
      ...(input.ensureChat ? { ensureChat: input.ensureChat } : {})
    }
  )
  return {
    text: formatInboundPromptWithAttachments(
      [input.text, input.message.quoteText ?? undefined],
      resolved.promptLines
    ),
    images: resolved.inlineImagePaths,
    notice: resolved.notice,
    // A file or video is handed off as a path, not an inline image; only a batch where nothing
    // was saved counts as a failure.
    failed: !resolved.promptLines.some((line) => line.includes('saved at '))
  }
}
