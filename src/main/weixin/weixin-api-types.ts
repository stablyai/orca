// Wire types and guarded hosts for Tencent's official Weixin bot (iLink) API.
// Source: https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol.md

export const WEIXIN_OFFICIAL_API_BASE = 'https://ilinkai.weixin.qq.com'
export const WEIXIN_APP_ID = 'bot'
/** Plugin generation the backend expects in `base_info.channel_version` (3.x.x). */
export const WEIXIN_CHANNEL_VERSION = '3.0.1/orca'
export const WEIXIN_BOT_AGENT = 'Orca'

/** Official domains the bot API answers on; anything else is refused before a request is made. */
const OFFICIAL_API_HOSTS: readonly string[] = ['ilinkai.weixin.qq.com']
const OFFICIAL_HOST_SUFFIXES: readonly string[] = ['.weixin.qq.com', '.wx.qq.com']

/** A JSON object from the wire, without a cast: every field is read by one of the readers below. */
export function isWeixinRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export type WeixinApiErrorKind =
  | 'url_rejected'
  | 'network'
  | 'timeout'
  | 'http'
  | 'business'
  | 'unauthorized'
  | 'session_paused'

export class WeixinApiError extends Error {
  constructor(
    readonly kind: WeixinApiErrorKind,
    readonly method: string,
    readonly httpStatus: number,
    message: string,
    readonly ret?: number
  ) {
    super(message)
    this.name = 'WeixinApiError'
  }
}

export function isWeixinApiError(error: unknown): error is WeixinApiError {
  return error instanceof WeixinApiError
}

/** Only `https://<official host>[:443]` with no credentials is accepted as an API base. */
export function trustedWeixinBaseUrl(value: string): string | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    return null
  }
  if (url.port && url.port !== '443') {
    return null
  }
  const host = url.hostname.toLowerCase()
  const official =
    OFFICIAL_API_HOSTS.includes(host) ||
    OFFICIAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  if (!official) {
    return null
  }
  return `https://${host}`
}

/** A redirect host arrives bare; it must pass the same official-host check. */
export function trustedWeixinRedirectBase(host: string): string | null {
  return trustedWeixinBaseUrl(`https://${host.trim()}`)
}

/** Loopback HTTP bases for the offline fake server in tests only; never used by a real host. */
export function loopbackWeixinBaseUrl(value: string): string | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' || url.username || url.password) {
    return null
  }
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    return null
  }
  return `${url.protocol}//${url.host}`
}

/** The CDN reference a media item carries: where to download it and how to decrypt it. */
export type WeixinCdnMediaRef = {
  encrypt_query_param?: string
  /** base64 of either the 16 raw key bytes or its 32 hex characters. */
  aes_key?: string
  encrypt_type?: number
  /** A complete CDN URL, preferred over one built from the base and query param. */
  full_url?: string
}

export type WeixinMessageItem = {
  type?: number
  text_item?: { text?: string }
  image_item?: { aeskey?: string; mid_size?: number; media?: WeixinCdnMediaRef }
  /** `text` is WeChat's own transcript, when it made one. */
  voice_item?: { text?: string; playtime?: number; media?: WeixinCdnMediaRef }
  /** `len` is the plaintext size, sent as a decimal string. */
  file_item?: { file_name?: string; len?: string | number; media?: WeixinCdnMediaRef }
  /** `video_size` is the ciphertext size set by the sender. */
  video_item?: { video_size?: number; media?: WeixinCdnMediaRef }
  ref_msg?: unknown
}

export type WeixinMessage = {
  seq?: number
  message_id?: number
  from_user_id?: string
  to_user_id?: string
  client_id?: string
  create_time_ms?: number
  delete_time_ms?: number
  session_id?: string
  group_id?: string
  message_type?: number
  message_state?: number
  item_list?: WeixinMessageItem[]
  context_token?: string
  run_id?: string
}

export const WEIXIN_MESSAGE_TYPE_USER = 1
export const WEIXIN_MESSAGE_TYPE_BOT = 2
export const WEIXIN_ITEM_TEXT = 1
export const WEIXIN_ITEM_IMAGE = 2
export const WEIXIN_ITEM_VOICE = 3
export const WEIXIN_ITEM_FILE = 4
export const WEIXIN_ITEM_VIDEO = 5

/** getUpdates body: the previous response's cursor, empty for the first poll. */
export type WeixinGetUpdatesResult = {
  messages: WeixinMessage[]
  cursor: string
  longPollingTimeoutMs?: number
}

export const WEIXIN_QR_STATUSES = [
  'wait',
  'scaned',
  'confirmed',
  'expired',
  'need_verifycode',
  'confirmed_but_need_verifycode',
  'verify_code_blocked',
  'scaned_but_redirect',
  'binded_redirect'
] as const
export type WeixinQrStatusName = (typeof WEIXIN_QR_STATUSES)[number]

export type WeixinQrStatus = {
  status: string
  botToken?: string
  ilinkBotId?: string
  baseurl?: string
  ilinkUserId?: string
  redirectHost?: string
}

export type WeixinQrCode = { qrcode: string; qrcodeImageContent: string }
