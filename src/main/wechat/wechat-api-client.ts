/* eslint-disable max-lines -- the iLink client owns getupdates, sendmessage and the CDN upload pipeline together. */
// The WeChat iLink bot API: long-poll getupdates, sendmessage, and the CDN upload pipeline for
// media (image/voice/file), with the token and app headers the CGI gateway expects.
// Mirrors the protocol the openclaw-weixin bridge proved out.
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { createDecipheriv } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

/** The iLink gateway every bot token talks to. */
export const WECHAT_ILINK_BASE_URL = 'https://ilinkai.weixin.qq.com'

/** The outbound media ceiling: iLink rejects larger uploads, and the host must not buffer one
 *  first. 64 MiB covers the protocol's media classes with headroom. */
export const WECHAT_UPLOAD_MAX_BYTES = 64 * 1024 * 1024

/** The CDN that stores uploaded media; distinct from the API gateway. */
export const WECHAT_CDN_BASE_URL = 'https://novac2c.cdn.weixin.qq.com/c2c'

const DEFAULT_LONG_POLL_TIMEOUT_MS = 35_000
const DEFAULT_API_TIMEOUT_MS = 15_000
const UPLOAD_MAX_RETRIES = 3
const UPLOAD_ATTEMPT_TIMEOUT_MS = 30_000
/** iLink UploadMediaType, from the proto enum. */
export const WECHAT_UPLOAD_MEDIA_TYPE = {
  IMAGE: 1,
  VIDEO: 2,
  FILE: 3,
  VOICE: 4
} as const
export type WechatUploadMediaType =
  (typeof WECHAT_UPLOAD_MEDIA_TYPE)[keyof typeof WECHAT_UPLOAD_MEDIA_TYPE]
const BOT_AGENT = 'Orca'

const TextItemSchema = lazyZodSchema(() => z.object({ text: z.string().optional() }))
/** The CDN locator an inbound media item carries: where to fetch it and how to undo the seal. */
const InboundMediaSchema = lazyZodSchema(() =>
  z.object({
    encrypt_query_param: z.string().optional(),
    aes_key: z.string().optional(),
    full_url: z.string().optional()
  })
)
/** One inbound media item's CDN locator, as the poller carries it to the attachment pipeline. */
export type WechatInboundMedia = z.infer<typeof InboundMediaSchema>
const VoiceItemSchema = lazyZodSchema(() =>
  z.object({
    encode_type: z.number().optional(),
    bits_per_sample: z.number().optional(),
    sample_rate: z.number().optional(),
    playtime: z.number().optional(),
    text: z.string().optional(),
    media: InboundMediaSchema.optional()
  })
)
const FileItemSchema = lazyZodSchema(() =>
  z.object({
    file_name: z.string().optional(),
    md5: z.string().optional(),
    len: z.string().optional(),
    media: InboundMediaSchema.optional()
  })
)
const ImageItemSchema = lazyZodSchema(() =>
  z.object({
    media: InboundMediaSchema.optional(),
    /** The image form's own key, when it carries none inside media. */
    aeskey: z.string().optional()
  })
)
const MessageItemSchema = lazyZodSchema(() =>
  z.object({
    type: z.number().optional(),
    text_item: TextItemSchema.optional(),
    voice_item: VoiceItemSchema.optional(),
    file_item: FileItemSchema.optional(),
    image_item: ImageItemSchema.optional()
  })
)
const WeixinMessageSchema = lazyZodSchema(() =>
  z.object({
    seq: z.number().optional(),
    message_id: z.string().optional(),
    from_user_id: z.string().optional(),
    to_user_id: z.string().optional(),
    message_type: z.number().optional(),
    message_state: z.number().optional(),
    item_list: z.array(MessageItemSchema).optional(),
    context_token: z.string().optional(),
    group_id: z.string().optional()
  })
)
const GetUpdatesRespSchema = lazyZodSchema(() =>
  z.object({
    ret: z.number().optional(),
    errcode: z.number().optional(),
    errmsg: z.string().optional(),
    msgs: z.array(WeixinMessageSchema).optional(),
    get_updates_buf: z.string().optional(),
    longpolling_timeout_ms: z.number().optional()
  })
)
const SendMessageRespSchema = lazyZodSchema(() =>
  z.object({
    message_id: z.string().optional(),
    ret: z.number().optional(),
    errcode: z.number().optional(),
    errmsg: z.string().optional()
  })
)
type SendMessageResp = z.infer<typeof SendMessageRespSchema>

/** A sendmessage success must be an object: an HTTP 200 body of `[]` or null carries no
 *  acceptance, and both send paths must not read it as one. */
function validateSendMessageResp(parsed: unknown): void {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new WechatApiError('sendMessage: unreadable response')
  }
}

export type WeixinMessage = z.infer<typeof WeixinMessageSchema>
export type GetUpdatesResponse = z.infer<typeof GetUpdatesRespSchema>

export class WechatApiError extends Error {
  readonly httpStatus?: number
  readonly errcode?: number
  constructor(message: string, options?: { httpStatus?: number; errcode?: number }) {
    super(message)
    this.name = 'WechatApiError'
    this.httpStatus = options?.httpStatus
    this.errcode = options?.errcode
  }
}

/** True when the token is stale/expired: the server paused this bot's session for an hour. */
export function isStaleWechatTokenError(error: unknown): boolean {
  return error instanceof WechatApiError && error.errcode === -14
}

export type WechatApiClientOptions = {
  baseUrl?: string
  token: string
  timeoutMs?: number
  fetchFn?: typeof fetch
}

export class WechatApiClient {
  private readonly baseUrl: string
  private readonly token: string
  private readonly fetchFn: typeof fetch
  private readonly timeoutMs: number
  private nextTimeoutMs: number = DEFAULT_LONG_POLL_TIMEOUT_MS

  constructor(options: WechatApiClientOptions) {
    this.baseUrl = options.baseUrl ?? WECHAT_ILINK_BASE_URL
    this.token = options.token.trim()
    this.fetchFn = options.fetchFn ?? fetch
    this.timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS
  }

  /** The server's suggested next long-poll hold, from the last response. */
  get suggestedLongPollMs(): number {
    return this.nextTimeoutMs
  }

  async getUpdates(
    getUpdatesBuf: string,
    options?: { timeoutMs?: number; abortSignal?: AbortSignal }
  ): Promise<GetUpdatesResponse> {
    const timeoutMs = options?.timeoutMs ?? this.nextTimeoutMs ?? DEFAULT_LONG_POLL_TIMEOUT_MS
    const resp = await this.post<GetUpdatesResponse>(
      'ilink/bot/getupdates',
      { get_updates_buf: getUpdatesBuf, base_info: this.baseInfo() },
      {
        timeoutMs,
        abortSignal: options?.abortSignal,
        label: 'getUpdates',
        // uint64 message ids round past 2^53 in JSON.parse; keep them distinct as strings.
        preserveBigInts: true,
        validate: (parsed) => {
          const msgs = (parsed as GetUpdatesResponse).msgs
          if (msgs !== undefined && !Array.isArray(msgs)) {
            throw new WechatApiError('getUpdates: msgs is not a list')
          }
        }
      }
    )
    const failed =
      (resp.ret !== undefined && resp.ret !== 0) ||
      (resp.errcode !== undefined && resp.errcode !== 0)
    if (failed) {
      throw new WechatApiError(
        `getUpdates ret=${resp.ret ?? 0} errcode=${resp.errcode ?? 0} errmsg=${resp.errmsg ?? ''}`,
        { errcode: resp.errcode || resp.ret }
      )
    }
    if (resp.longpolling_timeout_ms && resp.longpolling_timeout_ms > 0) {
      this.nextTimeoutMs = resp.longpolling_timeout_ms
    }
    return resp
  }

  /** The sendmessage envelope shared by every send path; the caller supplies the item list. */
  private buildMessageBody(
    toUserId: string,
    itemList: WechatSendItem[],
    contextToken?: string
  ): Record<string, unknown> {
    return {
      msg: {
        from_user_id: '',
        to_user_id: toUserId,
        client_id: `orca-${randomBytes(8).toString('hex')}`,
        message_type: 2, // BOT
        message_state: 2, // FINISH
        item_list: itemList,
        ...(contextToken ? { context_token: contextToken } : {})
      },
      base_info: this.baseInfo()
    }
  }

  async sendMessage(toUserId: string, text: string, contextToken?: string): Promise<string> {
    const resp = await this.post<SendMessageResp>(
      'ilink/bot/sendmessage',
      this.buildMessageBody(toUserId, [{ type: 1, text_item: { text } }], contextToken),
      { timeoutMs: this.timeoutMs, label: 'sendMessage', validate: validateSendMessageResp }
    )
    const failed =
      (resp.ret !== undefined && resp.ret !== 0) ||
      (resp.errcode !== undefined && resp.errcode !== 0)
    if (failed) {
      throw new WechatApiError(
        `sendMessage ret=${resp.ret ?? 0} errcode=${resp.errcode ?? 0} errmsg=${resp.errmsg ?? ''}`,
        { errcode: resp.errcode || resp.ret }
      )
    }
    // A successful sendmessage may omit message_id ({"ret":0,"errmsg":""}); only a nonzero
    // ret/errcode is a failure, so a missing id is not one.
    return resp.message_id ?? ''
  }

  /**
   * Fetch one inbound media item's ciphertext from the CDN and undo its AES-128-ECB seal, the
   * mirror of the upload pipeline. The key arrives hex, as the upload writes it.
   */
  async downloadMedia(
    media: WechatInboundMedia,
    options: { signal?: AbortSignal; maxBytes?: number; key?: string } = {}
  ): Promise<Buffer> {
    const param = media.encrypt_query_param?.trim()
    const base = media.full_url?.trim()
    // The protocol allows a locator with only the encrypted param: build the CDN download URL.
    const url = new URL(
      base ||
        `${WECHAT_CDN_BASE_URL}/download${param ? `?encrypted_query_param=${encodeURIComponent(param)}` : ''}`
    )
    if (base && param) {
      url.searchParams.set('encrypt_query_param', param)
    }
    if (!isOfficialWechatUrl(url)) {
      throw new WechatApiError(`downloadMedia: non-official host ${url.hostname}`)
    }
    const res = await fetchOfficialWechat(this.fetchFn, url, {
      method: 'GET',
      ...(options.signal ? { signal: options.signal } : {})
    })
    if (!res.ok) {
      throw new WechatApiError(`downloadMedia HTTP ${res.status}`, { httpStatus: res.status })
    }
    // Bound the read before buffering: the resolver's limit, plus AES padding headroom.
    const cap = (options.maxBytes ?? Infinity) + 32
    const chunks: Buffer[] = []
    let size = 0
    const body = res.body as AsyncIterable<Uint8Array> | null | undefined
    if (body) {
      for await (const chunk of body) {
        size += chunk.byteLength
        if (size > cap) {
          throw new WechatApiError(`downloadMedia: over the ${options.maxBytes}-byte limit`)
        }
        chunks.push(Buffer.from(chunk))
      }
    } else {
      const whole = Buffer.from(await res.arrayBuffer())
      if (whole.byteLength > cap) {
        throw new WechatApiError(`downloadMedia: over the ${options.maxBytes}-byte limit`)
      }
      chunks.push(whole)
    }
    const ciphertext = Buffer.concat(chunks)
    const keyRaw = (options.key ?? media.aes_key)?.trim()
    if (!keyRaw) {
      return ciphertext
    }
    const decipher = createDecipheriv('aes-128-ecb', decodeWechatMediaKey(keyRaw), null)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  }

  /**
   * Send one item per sendmessage call: text first (as a caption when present), then media.
   * Returns the last server message id, like openclaw's sendMediaItems.
   */
  async sendItems(
    toUserId: string,
    items: readonly WechatSendItem[],
    contextToken?: string
  ): Promise<WechatSendResult> {
    let lastMessageId = ''
    for (const item of items) {
      const resp = await this.post<SendMessageResp>(
        'ilink/bot/sendmessage',
        this.buildMessageBody(toUserId, [item], contextToken),
        { timeoutMs: this.timeoutMs, label: 'sendItems', validate: validateSendMessageResp }
      )
      // iLink signals failure with either `ret` or `errcode` depending on the endpoint; treat any
      // nonzero as an error so a session-timeout (-14) never masquerades as an empty send.
      const sendFailed =
        (resp.ret !== undefined && resp.ret !== 0) ||
        (resp.errcode !== undefined && resp.errcode !== 0)
      const sendErrcode = resp.errcode || resp.ret
      if (sendFailed) {
        throw new WechatApiError(`sendItems errcode=${sendErrcode} errmsg=${resp.errmsg ?? ''}`, {
          errcode: sendErrcode
        })
      }
      // A successful item may omit message_id; keep the last id the server did return.
      lastMessageId = resp.message_id ?? lastMessageId
    }
    return { messageId: lastMessageId }
  }
  async uploadMedia(params: {
    filePath: string
    toUserId: string
    mediaType: WechatUploadMediaType
    label: string
    abortSignal?: AbortSignal
  }): Promise<WechatUploadedMedia> {
    // Bound the read itself: a huge file must not be buffered before iLink can reject it, and a
    // file that grows after the stat check is still capped by the read limit.
    const statResult = await stat(params.filePath)
    if (statResult.size > WECHAT_UPLOAD_MAX_BYTES) {
      throw new WechatApiError(
        `${params.label}: file too large (${statResult.size} > ${WECHAT_UPLOAD_MAX_BYTES} bytes)`
      )
    }
    const plaintext = await readFile(params.filePath)
    if (plaintext.length > WECHAT_UPLOAD_MAX_BYTES) {
      throw new WechatApiError(
        `${params.label}: file too large (${plaintext.length} > ${WECHAT_UPLOAD_MAX_BYTES} bytes)`
      )
    }
    const rawsize = plaintext.length
    const rawfilemd5 = createHash('md5').update(plaintext).digest('hex')
    const filesize = aesEcbPaddedSize(rawsize)
    const filekey = randomBytes(16).toString('hex')
    const aeskey = randomBytes(16)
    const uploadUrlResp = await this.getUploadUrl({
      filekey,
      media_type: params.mediaType,
      to_user_id: params.toUserId,
      rawsize,
      rawfilemd5,
      filesize,
      no_need_thumb: true,
      aeskey: aeskey.toString('hex')
    })
    const uploadFullUrl = uploadUrlResp.upload_full_url?.trim()
    const uploadParam = uploadUrlResp.upload_param
    if (!uploadFullUrl && !uploadParam) {
      throw new WechatApiError(
        `${params.label}: getUploadUrl returned no upload URL (need upload_full_url or upload_param)`
      )
    }
    const downloadParam = await this.uploadBufferToCdn({
      buf: plaintext,
      uploadFullUrl: uploadFullUrl || undefined,
      uploadParam: uploadParam ?? undefined,
      filekey,
      aeskey,
      label: params.label,
      abortSignal: params.abortSignal
    })
    return {
      filekey,
      downloadParam,
      aeskey: aeskey.toString('hex'),
      fileSize: rawsize,
      fileSizeCiphertext: filesize
    }
  }

  async sendTextMessage(options: WechatSendTextOptions): Promise<WechatSendResult> {
    const items: WechatSendItem[] = [{ type: 1, text_item: { text: options.text } }]
    return this.sendItems(options.toUserId, items, options.contextToken)
  }

  async sendImageMessage(options: WechatSendImageOptions): Promise<WechatSendResult> {
    const uploaded = await this.uploadMedia({
      filePath: options.filePath,
      toUserId: options.toUserId,
      mediaType: WECHAT_UPLOAD_MEDIA_TYPE.IMAGE,
      label: 'sendImageMessage'
    })
    const items: WechatSendItem[] = []
    if (options.caption) {
      items.push({ type: 1, text_item: { text: options.caption } })
    }
    items.push({
      type: 2,
      image_item: {
        media: mediaTriple(uploaded),
        mid_size: uploaded.fileSizeCiphertext
      }
    })
    return this.sendItems(options.toUserId, items, options.contextToken)
  }

  async sendVoiceMessage(options: WechatSendVoiceOptions): Promise<WechatSendResult> {
    const uploaded = await this.uploadMedia({
      filePath: options.filePath,
      toUserId: options.toUserId,
      mediaType: WECHAT_UPLOAD_MEDIA_TYPE.VOICE,
      label: 'sendVoiceMessage'
    })
    const items: WechatSendItem[] = []
    if (options.caption) {
      items.push({ type: 1, text_item: { text: options.caption } })
    }
    items.push({
      type: 3,
      voice_item: {
        media: mediaTriple(uploaded),
        encode_type: options.encodeType ?? 7, // 7 = mp3
        ...(options.bitsPerSample !== undefined ? { bits_per_sample: options.bitsPerSample } : {}),
        ...(options.sampleRate !== undefined ? { sample_rate: options.sampleRate } : {}),
        ...(options.playtimeMs !== undefined ? { playtime: options.playtimeMs } : {})
      }
    })
    return this.sendItems(options.toUserId, items, options.contextToken)
  }

  async sendFileMessage(options: WechatSendFileOptions): Promise<WechatSendResult> {
    const uploaded = await this.uploadMedia({
      filePath: options.filePath,
      toUserId: options.toUserId,
      mediaType: WECHAT_UPLOAD_MEDIA_TYPE.FILE,
      label: 'sendFileMessage'
    })
    const items: WechatSendItem[] = []
    if (options.caption) {
      items.push({ type: 1, text_item: { text: options.caption } })
    }
    items.push({
      type: 4,
      file_item: {
        media: mediaTriple(uploaded),
        file_name: options.fileName ?? options.filePath.split(/[\\/]/).pop() ?? 'file',
        len: String(uploaded.fileSize)
      }
    })
    return this.sendItems(options.toUserId, items, options.contextToken)
  }

  /** Ask iLink for a pre-signed CDN upload URL. */
  private async getUploadUrl(params: {
    filekey: string
    media_type: number
    to_user_id: string
    rawsize: number
    rawfilemd5: string
    filesize: number
    no_need_thumb: boolean
    aeskey: string
  }): Promise<{
    upload_full_url?: string
    upload_param?: string
    errcode?: number
    errmsg?: string
  }> {
    const resp = await this.post<{
      upload_full_url?: string
      upload_param?: string
      errcode?: number
      errmsg?: string
    }>(
      'ilink/bot/getuploadurl',
      { ...params, base_info: this.baseInfo() },
      { timeoutMs: this.timeoutMs, label: 'getUploadUrl' }
    )
    if (resp.errcode !== undefined && resp.errcode !== 0) {
      throw new WechatApiError(`getUploadUrl errcode=${resp.errcode} errmsg=${resp.errmsg ?? ''}`, {
        errcode: resp.errcode
      })
    }
    return resp
  }

  /**
   * POST the AES-128-ECB ciphertext to the CDN. The response header x-encrypted-param is the
   * download param the send item references. 4xx aborts immediately; 5xx retries up to 3 times.
   */
  private async uploadBufferToCdn(params: {
    buf: Buffer
    uploadFullUrl?: string
    uploadParam?: string
    filekey: string
    aeskey: Buffer
    label: string
    abortSignal?: AbortSignal
  }): Promise<string> {
    params.abortSignal?.throwIfAborted()
    const ciphertext = encryptAesEcb(params.buf, params.aeskey)
    const cdnUrl = params.uploadFullUrl
      ? params.uploadFullUrl
      : buildCdnUploadUrl({
          cdnBaseUrl: WECHAT_CDN_BASE_URL,
          uploadParam: params.uploadParam ?? '',
          filekey: params.filekey
        })
    let downloadParam: string | undefined
    let lastError: unknown
    for (let attempt = 1; attempt <= UPLOAD_MAX_RETRIES; attempt++) {
      params.abortSignal?.throwIfAborted()
      try {
        const attempt = new AbortController()
        const deadline = setTimeout(() => attempt.abort(), UPLOAD_ATTEMPT_TIMEOUT_MS)
        const onCallerAbort = () => attempt.abort()
        params.abortSignal?.addEventListener('abort', onCallerAbort, { once: true })
        let res: Response
        try {
          res = await fetchOfficialWechat(this.fetchFn, new URL(cdnUrl), {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: new Uint8Array(ciphertext),
            signal: attempt.signal
          })
        } finally {
          clearTimeout(deadline)
          params.abortSignal?.removeEventListener('abort', onCallerAbort)
        }
        if (res.status >= 400 && res.status < 500) {
          throw new WechatApiError(`CDN upload client error ${res.status}`, {
            httpStatus: res.status
          })
        }
        if (res.status !== 200) {
          throw new WechatApiError(`CDN upload server error ${res.status}`)
        }
        downloadParam = res.headers.get('x-encrypted-param') ?? undefined
        if (!downloadParam) {
          throw new WechatApiError('CDN upload response missing x-encrypted-param header')
        }
        break
      } catch (error) {
        params.abortSignal?.throwIfAborted()
        lastError = error
        if (
          error instanceof WechatApiError &&
          error.httpStatus !== undefined &&
          error.httpStatus >= 400 &&
          error.httpStatus < 500
        ) {
          throw error
        }
      }
    }
    if (!downloadParam) {
      throw lastError instanceof Error
        ? lastError
        : new WechatApiError(`CDN upload failed after ${UPLOAD_MAX_RETRIES} attempts`)
    }
    return downloadParam
  }

  private baseInfo(): { channel_version: string; bot_agent: string } {
    return { channel_version: channelVersion(), bot_agent: BOT_AGENT }
  }

  private async post<T>(
    endpoint: string,
    body: unknown,
    options: {
      timeoutMs: number
      abortSignal?: AbortSignal
      label: string
      preserveBigInts?: boolean
      validate?: (parsed: unknown) => void
    }
  ): Promise<T> {
    const url = new URL(endpoint, this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeoutMs)
    const onCallerAbort = () => controller.abort()
    options.abortSignal?.addEventListener('abort', onCallerAbort, { once: true })
    try {
      // Authenticated API POSTs go through the same redirect-aware official-host helper as
      // media, so a body-preserving redirect cannot forward message or poll data outward.
      const res = await fetchOfficialWechat(this.fetchFn, url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          AuthorizationType: 'ilink_bot_token',
          Authorization: `Bearer ${this.token}`,
          'iLink-App-Id': 'bot',
          'iLink-App-ClientVersion': String(weixinClientVersion()),
          'X-WECHAT-UIN': randomWechatUin()
        },
        body: JSON.stringify(body),
        signal: controller.signal
      })
      const rawText = await res.text()
      if (!res.ok) {
        throw new WechatApiError(`${options.label} HTTP ${res.status}: ${rawText.slice(0, 200)}`, {
          httpStatus: res.status
        })
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(options.preserveBigInts ? preserveBigIntIntegers(rawText) : rawText)
      } catch {
        throw new WechatApiError(`${options.label}: unreadable response`)
      }
      options.validate?.(parsed)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the endpoint's JSON shape is the response type; callers pass the matching T.
      return parsed as T
    } finally {
      clearTimeout(timer)
      options.abortSignal?.removeEventListener('abort', onCallerAbort)
    }
  }
}

/** iLink sends message_id as a uint64 JSON number; JSON.parse rounds past 2^53, so quote the
 *  long integers before parsing and keep them distinct downstream. Only integers outside JSON
 *  strings are rewritten: a text item containing [1234567890123456] must stay parseable. */
function preserveBigIntIntegers(raw: string): string {
  let out = ''
  let inString = false
  let escaped = false
  let segmentStart = 0
  const flush = (end: number): void => {
    out += raw.slice(segmentStart, end).replace(/([:,[[]\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"')
  }
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === '\\' && inString) {
      escaped = true
      continue
    }
    if (ch === '"') {
      if (!inString) {
        flush(i)
        out += '"'
        segmentStart = i + 1
      } else {
        out += `${raw.slice(segmentStart, i)}"`
        segmentStart = i + 1
      }
      inString = !inString
    }
  }
  flush(raw.length)
  return out
}

/** The bearer and media destinations must stay on Tencent's published WeChat hosts. */
function isOfficialWechatUrl(url: URL): boolean {
  return (
    url.protocol === 'https:' &&
    (url.hostname === 'weixin.qq.com' || url.hostname.endsWith('.weixin.qq.com'))
  )
}

/** Setup and QR adoption validate a server-supplied baseurl with the same policy. */
export function isOfficialWechatHostUrl(raw: string): boolean {
  try {
    return isOfficialWechatUrl(new URL(raw))
  } catch {
    return false
  }
}

/** Fetch with the official-host policy applied to every redirect hop. */
async function fetchOfficialWechat(
  fetchFn: (input: string, init?: RequestInit) => Promise<Response>,
  url: URL,
  init: RequestInit
): Promise<Response> {
  // The first request must obey the same host policy as every redirect hop: an out-of-policy
  // upload URL would otherwise transfer the encrypted body before any check runs.
  if (!isOfficialWechatUrl(url)) {
    throw new WechatApiError(`non-official host ${url.hostname}`)
  }
  let current = url
  for (let hop = 0; hop <= 3; hop++) {
    const res = await fetchFn(current.toString(), { ...init, redirect: 'manual' })
    if (res.status < 300 || res.status >= 400) {
      return res
    }
    const location = res.headers.get('location')
    if (!location) {
      return res
    }
    const next = new URL(location, current)
    if (!isOfficialWechatUrl(next)) {
      throw new WechatApiError(`redirect to non-official host ${next.hostname}`)
    }
    current = next
  }
  throw new WechatApiError('too many redirects')
}

function randomWechatUin(): string {
  return Buffer.from(String(randomBytes(4).readUInt32BE(0)), 'utf-8').toString('base64')
}

/** The protocol's key is base64 of 16 raw bytes or a 32-char hex key, or base64 wrapping the hex
 *  form; normalize every accepted shape to 16 bytes. */
function decodeWechatMediaKey(raw: string): Buffer {
  const decoded = Buffer.from(raw, 'base64')
  const hex = decoded.toString('ascii')
  const key = /^[0-9a-fA-F]{32}$/.test(raw)
    ? Buffer.from(raw, 'hex')
    : /^[0-9a-fA-F]{32}$/.test(hex)
      ? Buffer.from(hex, 'hex')
      : decoded
  if (key.length !== 16) {
    throw new WechatApiError(`downloadMedia: invalid AES key length ${key.length}`)
  }
  return key
}

let cachedChannelVersion: string | null = null
function channelVersion(): string {
  cachedChannelVersion ??= readChannelVersion()
  return cachedChannelVersion
}

function readChannelVersion(): string {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: package.json's shape is known here; only its version field is read.
    const pkg = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf-8')
    ) as { version?: string }
    return pkg.version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

let cachedClientVersion: number | null = null
/** uint32 0x00MMNNPP: major<<16 | minor<<8 | patch, like the iLink apps' own header. */
function weixinClientVersion(): number {
  cachedClientVersion ??= clientVersionFrom(channelVersion())
  return cachedClientVersion
}

function clientVersionFrom(version: string): number {
  const parts = version.split('.').map((part) => Number.parseInt(part, 10))
  const major = parts[0] || 0
  const minor = parts[1] || 0
  const patch = parts[2] || 0
  return ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff)
}

/** AES-128-ECB (PKCS7) encryption for CDN uploads, matching the openclaw-weixin bridge. */
function encryptAesEcb(plaintext: Buffer, key: Buffer): Buffer {
  const cipher = createCipheriv('aes-128-ecb', key, null)
  return Buffer.concat([cipher.update(plaintext), cipher.final()])
}

/** AES-128-ECB ciphertext size with PKCS7 padding to a 16-byte boundary. */
function aesEcbPaddedSize(plaintextSize: number): number {
  return Math.ceil((plaintextSize + 1) / 16) * 16
}

/** CDN upload URL when the server gives only upload_param; upload_full_url wins. */
function buildCdnUploadUrl(params: {
  cdnBaseUrl: string
  uploadParam: string
  filekey: string
}): string {
  const base = params.cdnBaseUrl.endsWith('/') ? params.cdnBaseUrl : `${params.cdnBaseUrl}/`
  return `${base}upload?encrypted_query_param=${encodeURIComponent(params.uploadParam)}&filekey=${encodeURIComponent(params.filekey)}`
}

/** The media triple every CDN-referenced send item carries; aes_key is base64 of the hex key. */
function mediaTriple(uploaded: WechatUploadedMedia): {
  encrypt_query_param: string
  aes_key: string
  encrypt_type: number
} {
  return {
    encrypt_query_param: uploaded.downloadParam,
    aes_key: Buffer.from(uploaded.aeskey, 'hex').toString('base64'),
    encrypt_type: 1
  }
}

/** The media triple every CDN-referenced send item carries; aes_key is base64 of the hex key. */
type WechatMediaTriple = {
  encrypt_query_param: string
  aes_key: string
  encrypt_type: number
}

/** A CDN-referenced message item: media triple plus the item's own fields. */
export type WechatSendItem =
  | { type: 1; text_item: { text: string } }
  | {
      type: 2
      image_item: {
        media: WechatMediaTriple
        mid_size: number
      }
    }
  | {
      type: 3
      voice_item: {
        media: WechatMediaTriple
        encode_type: number
        bits_per_sample?: number
        sample_rate?: number
        playtime?: number
      }
    }
  | {
      type: 4
      file_item: {
        media: WechatMediaTriple
        file_name: string
        len: string
      }
    }

/** One uploaded file, ready to become a send item. */
export type WechatUploadedMedia = {
  filekey: string
  /** CDN download param from the upload response's x-encrypted-param header. */
  downloadParam: string
  /** AES-128-ECB key, hex-encoded; media.aes_key carries it base64-encoded. */
  aeskey: string
  /** Plaintext size in bytes. */
  fileSize: number
  /** AES-128-ECB ciphertext size (PKCS7 padded). */
  fileSizeCiphertext: number
}

export type WechatSendTextOptions = {
  toUserId: string
  text: string
  contextToken?: string
  /** Send as a separate TEXT message before the media item, like openclaw's captions. */
  caption?: boolean
}

export type WechatSendImageOptions = {
  toUserId: string
  /** Local file path to upload. */
  filePath: string
  contextToken?: string
  caption?: string
}

export type WechatSendVoiceOptions = {
  toUserId: string
  /** Local audio file path to upload. */
  filePath: string
  contextToken?: string
  caption?: string
  /** Audio encoding; 1=pcm 4=speex 5=amr 6=silk 7=mp3. Default mp3. */
  encodeType?: number
  sampleRate?: number
  bitsPerSample?: number
  /** Voice length in milliseconds; the app shows it as the bubble's duration. */
  playtimeMs?: number
}

export type WechatSendFileOptions = {
  toUserId: string
  filePath: string
  fileName?: string
  contextToken?: string
  caption?: string
}

export type WechatSendResult = { messageId: string }
