import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import type { DoubaoSpeechCredentials } from '../../shared/speech/speech-types'

export const DOUBAO_SAUC_ENDPOINT = 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async'
export const DEFAULT_DOUBAO_RESOURCE_ID = 'volc.seedasr.sauc.duration'
export const DOUBAO_SAUC_RESOURCE_IDS = [
  'volc.seedasr.sauc.duration',
  'volc.seedasr.sauc.concurrent',
  'volc.bigasr.sauc.duration',
  'volc.bigasr.sauc.concurrent'
] as const

const PROTOCOL_VERSION = 1
const HEADER_WORDS = 1
const MESSAGE_FULL_CLIENT_REQUEST = 0x1
const MESSAGE_AUDIO_ONLY_REQUEST = 0x2
const MESSAGE_FULL_SERVER_RESPONSE = 0x9
const MESSAGE_ERROR_RESPONSE = 0xf
const MAX_DECOMPRESSED_RESPONSE_BYTES = 1024 * 1024
const gzipAsync = promisify(gzip)
const gunzipAsync = promisify(gunzip)
const FLAG_SEQUENCE = 0x1
const SERIALIZATION_NONE = 0
const SERIALIZATION_JSON = 1
const COMPRESSION_NONE = 0
const COMPRESSION_GZIP = 1

export type DoubaoSaucDecodedFrame = {
  messageType: number
  sequence?: number
  event?: number
  isLastPackage?: boolean
  errorCode?: number
  payload: unknown
}

export function sanitizeDoubaoSpeechError(
  message: string,
  credentials: Pick<DoubaoSpeechCredentials, 'apiKey' | 'appKey' | 'accessKey'>
): string {
  let safe = message
  for (const secret of [credentials.apiKey, credentials.appKey, credentials.accessKey]) {
    if (secret) {
      safe = safe.split(secret).join('[redacted]')
    }
  }
  return safe
    .replace(/(X-Api-(?:Key|Access-Key|App-Key)\s*:\s*)[^\s,]+/gi, '$1[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .trim()
}

export function doubaoSaucHeaders(
  credentials: DoubaoSpeechCredentials,
  connectId: string = randomUUID(),
  requestId: string = randomUUID()
): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Api-Resource-Id': credentials.resourceId,
    'X-Api-Connect-Id': connectId,
    'X-Api-Request-Id': requestId
  }
  if (credentials.authMode === 'api-key') {
    headers['X-Api-Key'] = credentials.apiKey
  } else {
    headers['X-Api-App-Key'] = credentials.appKey
    headers['X-Api-Access-Key'] = credentials.accessKey
  }
  return headers
}

export function buildDoubaoSaucRequest({
  connectId,
  language,
  vocabulary
}: {
  connectId: string
  language?: string
  vocabulary?: readonly string[]
}): Record<string, unknown> {
  const audio: Record<string, unknown> = {
    format: 'pcm',
    codec: 'raw',
    rate: 16_000,
    bits: 16,
    channel: 1
  }
  const languageHint = doubaoLanguageHint(language)
  if (languageHint) {
    audio.language = languageHint
  }

  const request: Record<string, unknown> = {
    model_name: 'bigmodel',
    enable_itn: true,
    enable_punc: true,
    enable_ddc: true,
    enable_nonstream: true,
    show_utterances: true,
    result_type: 'full'
  }
  const hotwords = [...new Set(vocabulary ?? [])].filter(Boolean).slice(0, 100)
  if (hotwords.length > 0) {
    request.corpus = {
      context: JSON.stringify({ hotwords: hotwords.map((word) => ({ word })) })
    }
  }

  return {
    user: { uid: connectId },
    audio,
    request
  }
}

function doubaoLanguageHint(language?: string): string | undefined {
  if (!language || language === 'auto') {
    return undefined
  }
  const base = language.toLowerCase().split('-')[0]
  const hints: Record<string, string> = {
    af: 'af-ZA',
    ar: 'ar-SA',
    az: 'az-AZ',
    be: 'be-BY',
    bg: 'bg-BG',
    bn: 'bn-BD',
    bs: 'bs-BA',
    ca: 'ca-ES',
    cs: 'cs-CZ',
    cy: 'cy-GB',
    da: 'da-DK',
    de: 'de-DE',
    el: 'el-GR',
    en: 'en-US',
    es: 'es-MX',
    et: 'et-EE',
    fa: 'fa-IR',
    fi: 'fi-FI',
    fr: 'fr-FR',
    gl: 'gl-ES',
    he: 'he-IL',
    hi: 'hi-IN',
    hr: 'hr-HR',
    hu: 'hu-HU',
    hy: 'hy-AM',
    id: 'id-ID',
    is: 'is-IS',
    it: 'it-IT',
    ja: 'ja-JP',
    kk: 'kk-KZ',
    kn: 'kn-IN',
    ko: 'ko-KR',
    lt: 'lt-LT',
    lv: 'lv-LV',
    mi: 'mi-NZ',
    mk: 'mk-MK',
    mr: 'mr-IN',
    fil: 'fil-PH',
    ms: 'ms-MY',
    ne: 'ne-NP',
    nl: 'nl-NL',
    no: 'no-NO',
    pl: 'pl-PL',
    pt: 'pt-BR',
    ro: 'ro-RO',
    ru: 'ru-RU',
    sk: 'sk-SK',
    sl: 'sl-SI',
    sr: 'sr-RS',
    sv: 'sv-SE',
    sw: 'sw-KE',
    ta: 'ta-IN',
    th: 'th-TH',
    tl: 'fil-PH',
    tr: 'tr-TR',
    uk: 'uk-UA',
    ur: 'ur-PK',
    vi: 'vi-VN',
    zh: 'zh-CN',
    yue: 'yue-CN'
  }
  return hints[base]
}

export async function encodeDoubaoFullClientRequest(
  request: Record<string, unknown>
): Promise<Buffer> {
  const payload = await gzipAsync(Buffer.from(JSON.stringify(request)))
  const body = Buffer.allocUnsafe(4 + payload.byteLength)
  body.writeUInt32BE(payload.byteLength, 0)
  payload.copy(body, 4)
  return encodeFrame(MESSAGE_FULL_CLIENT_REQUEST, 0, SERIALIZATION_JSON, COMPRESSION_GZIP, body)
}

export async function encodeDoubaoAudioRequest(
  pcm: Buffer,
  sequence: number,
  last = false
): Promise<Buffer> {
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > 0x7fffffff) {
    throw new RangeError('Doubao audio sequence must be a positive 32-bit integer')
  }
  const signedSequence = last ? -sequence : sequence
  const payload = await gzipAsync(pcm)
  const body = Buffer.allocUnsafe(8 + payload.byteLength)
  body.writeInt32BE(signedSequence, 0)
  body.writeUInt32BE(payload.byteLength, 4)
  payload.copy(body, 8)
  return encodeFrame(
    MESSAGE_AUDIO_ONLY_REQUEST,
    last ? 0x3 : FLAG_SEQUENCE,
    SERIALIZATION_NONE,
    COMPRESSION_GZIP,
    body
  )
}

function encodeFrame(
  messageType: number,
  flags: number,
  serialization: number,
  compression: number,
  body: Buffer
): Buffer {
  const frame = Buffer.allocUnsafe(4 + body.byteLength)
  frame[0] = (PROTOCOL_VERSION << 4) | HEADER_WORDS
  frame[1] = (messageType << 4) | flags
  frame[2] = (serialization << 4) | compression
  frame[3] = 0
  body.copy(frame, 4)
  return frame
}

export async function decodeDoubaoSaucFrame(input: Buffer): Promise<DoubaoSaucDecodedFrame> {
  if (input.byteLength < 4 || input[0] >> 4 !== PROTOCOL_VERSION) {
    throw new Error('Invalid Doubao SAUC frame header')
  }
  const headerLength = (input[0] & 0x0f) * 4
  if (headerLength < 4 || headerLength > input.byteLength) {
    throw new Error('Invalid Doubao SAUC frame header')
  }
  const messageType = input[1] >> 4
  const flags = input[1] & 0x0f
  const serialization = input[2] >> 4
  const compression = input[2] & 0x0f
  let offset = headerLength
  let sequence: number | undefined
  let event: number | undefined
  let isLastPackage = Boolean(flags & 0x2)
  let errorCode: number | undefined

  if (messageType === MESSAGE_ERROR_RESPONSE) {
    if (input.byteLength < offset + 8) {
      throw new Error('Invalid Doubao SAUC error frame')
    }
    errorCode = input.readUInt32BE(offset)
    offset += 4
  } else if (flags & FLAG_SEQUENCE) {
    if (input.byteLength < offset + 4) {
      throw new Error('Invalid Doubao SAUC sequence')
    }
    sequence = input.readInt32BE(offset)
    offset += 4
  }
  if (flags & 0x4) {
    if (input.byteLength < offset + 4) {
      throw new Error('Invalid Doubao SAUC event')
    }
    event = input.readInt32BE(offset)
    offset += 4
  }

  if (input.byteLength < offset + 4) {
    throw new Error('Invalid Doubao SAUC payload length')
  }
  const payloadLength = input.readUInt32BE(offset)
  offset += 4
  if (input.byteLength !== offset + payloadLength) {
    throw new Error('Invalid Doubao SAUC payload length')
  }

  let payload = input.subarray(offset)
  if (compression === COMPRESSION_GZIP && payload.byteLength > 0) {
    payload = await gunzipAsync(payload, { maxOutputLength: MAX_DECOMPRESSED_RESPONSE_BYTES })
  } else if (compression !== COMPRESSION_NONE) {
    throw new Error('Unsupported Doubao SAUC compression')
  }
  let decoded: unknown = payload
  if (serialization === SERIALIZATION_JSON && payload.byteLength > 0) {
    try {
      decoded = JSON.parse(payload.toString('utf8'))
    } catch {
      throw new Error('Invalid Doubao SAUC JSON payload')
    }
  } else if (serialization !== SERIALIZATION_NONE) {
    throw new Error('Unsupported Doubao SAUC serialization')
  }

  if (messageType === MESSAGE_ERROR_RESPONSE) {
    const message =
      typeof decoded === 'string'
        ? decoded
        : decoded && typeof decoded === 'object' && 'message' in decoded
          ? String(decoded.message)
          : Buffer.isBuffer(decoded)
            ? decoded.toString('utf8')
            : JSON.stringify(decoded)
    return { messageType, errorCode, event, isLastPackage, payload: message }
  }
  if (messageType !== MESSAGE_FULL_SERVER_RESPONSE) {
    throw new Error('Unexpected Doubao SAUC message type')
  }
  return { messageType, sequence, event, isLastPackage, payload: decoded }
}
