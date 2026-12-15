// Weixin's media CDN: official-host URLs only, AES-128-ECB decryption, and a bounded download.
import { createDecipheriv } from 'node:crypto'
import {
  loopbackWeixinBaseUrl,
  trustedWeixinBaseUrl,
  type WeixinCdnMediaRef
} from './weixin-api-types'

/** The protocol's default CDN base; a deployment may name its own official host instead. */
export const WEIXIN_CDN_BASE = 'https://novac2c.cdn.weixin.qq.com/c2c'

export type WeixinCdnErrorKind = 'url_rejected' | 'network' | 'http' | 'too_large'

export class WeixinCdnError extends Error {
  constructor(
    readonly kind: WeixinCdnErrorKind,
    message: string
  ) {
    super(message)
    this.name = 'WeixinCdnError'
  }
}

/** The same official-host rule as the API base, with the path and query a media URL carries. */
function trustedMediaUrl(value: string, allowLoopback: boolean): string | null {
  const official =
    trustedWeixinBaseUrl(value) ?? (allowLoopback ? loopbackWeixinBaseUrl(value) : null)
  if (!official) {
    return null
  }
  // Rebuilt from the checked origin, so no userinfo, port or odd scheme survives.
  const url = new URL(value)
  return `${official}${url.pathname}${url.search}`
}

/** A wire string, trimmed; anything else the wire sent is treated as absent. */
function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** A complete URL, preferring the server's `full_url` over one built from the query param. */
export function weixinCdnDownloadUrl(
  media: WeixinCdnMediaRef,
  options: { cdnBaseUrl?: string; allowLoopback?: boolean } = {}
): string | null {
  const allowLoopback = options.allowLoopback ?? false
  const full = text(media.full_url)
  if (full) {
    const trusted = trustedMediaUrl(full, allowLoopback)
    if (trusted) {
      return trusted
    }
  }
  const param = text(media.encrypt_query_param)
  const base = text(options.cdnBaseUrl) || WEIXIN_CDN_BASE
  if (!param || !trustedMediaUrl(base, allowLoopback)) {
    return null
  }
  const url = new URL(`${trustedMediaUrl(base, allowLoopback)!.replace(/\/+$/, '')}/download`)
  url.searchParams.set('encrypted_query_param', param)
  return url.toString()
}

/**
 * The 16 key bytes an `aes_key`/`aeskey` field carries: a bare 32-character hex string (as
 * `image_item.aeskey` is), or base64 of the raw 16 bytes or of those 32 hex characters. A field
 * that is not a string is no key at all, so the caller's own missing-key branch applies.
 */
export function decodeWeixinAesKey(value: unknown): Buffer | null {
  const trimmed = text(value)
  if (!trimmed) {
    return null
  }
  if (/^[0-9a-fA-F]{32}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex')
  }
  const decoded = Buffer.from(trimmed, 'base64')
  if (decoded.length === 16) {
    return decoded
  }
  const hex = decoded.toString('latin1')
  return decoded.length === 32 && /^[0-9a-fA-F]{32}$/.test(hex) ? Buffer.from(hex, 'hex') : null
}

/** AES-128-ECB with PKCS#7 padding, as the protocol's upload side produced it. */
export function decryptWeixinMedia(ciphertext: Buffer, key: Buffer): Buffer {
  const decipher = createDecipheriv('aes-128-ecb', key, null)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()])
}

/** Reads a media response whole; past `maxBytes` it stops rather than buffer the rest. */
export async function fetchWeixinCdnBytes(
  url: string,
  options: { signal: AbortSignal; maxBytes: number; fetchFn?: typeof fetch }
): Promise<Buffer> {
  const request = options.fetchFn ?? fetch
  let response: Response
  try {
    // A redirect could point at any host, so one is refused instead of followed.
    response = await request(url, { method: 'GET', redirect: 'error', signal: options.signal })
  } catch (error) {
    throw new WeixinCdnError(
      'network',
      error instanceof Error && error.name === 'AbortError'
        ? 'Media download timed out'
        : 'Media download failed'
    )
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined)
    throw new WeixinCdnError('http', `Media CDN answered HTTP ${response.status}`)
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > options.maxBytes) {
      await response.body.cancel().catch(() => undefined)
      throw new WeixinCdnError('too_large', 'Media exceeds the size limit')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
