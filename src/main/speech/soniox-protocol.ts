import { WebSocket, type RawData } from 'ws'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { CLOUD_TRANSCRIPTION_SAMPLE_RATE } from '../../shared/speech/dictation/dictation-finish-deadlines'
import { sanitizeOpenAiTranscriptionErrorMessage } from './openai-transcription-client'

export const SONIOX_REALTIME_URL = 'wss://stt-rt.soniox.com/transcribe-websocket'
export const SONIOX_REALTIME_MODEL = 'stt-rt-v6'
export const SONIOX_HANDSHAKE_TIMEOUT_MS = 10_000
export const SONIOX_MAX_PAYLOAD_BYTES = 1024 * 1024
export const SONIOX_MAX_BUFFERED_BYTES = 2 * 1024 * 1024
const SONIOX_FINISH_BASE_TIMEOUT_MS = 15_000
const SONIOX_UPLOAD_BYTES_PER_MS = 125
const CONTROL_TOKEN_RE = /^<[^>]+>$/
const HTTP_STATUS_RE = /Unexpected server response:\s*(\d{3})\b/

export type SonioxStreamConfig = {
  model: string
  audio_format: 'pcm_s16le'
  sample_rate: number
  num_channels: 1
  enable_endpoint_detection: true
  enable_language_identification: true
  language_hints?: string[]
  context?: { terms: string[] }
}

export type SonioxToken = {
  text: string
  is_final?: boolean
}

export type SonioxFrame = {
  tokens?: SonioxToken[]
  finished?: boolean
  error_code?: number | string
  error_message?: string
}

const sonioxFrameSchema = lazyZodSchema(
  () =>
    z.object({
      tokens: z
        .array(
          z.object({
            text: z.string(),
            is_final: z.boolean().optional()
          })
        )
        .optional(),
      finished: z.boolean().optional(),
      error_code: z.union([z.number(), z.string()]).optional(),
      error_message: z.string().optional()
    }) satisfies z.ZodType<SonioxFrame>
)

// Auth rides on the HTTP upgrade header; api_key in the JSON config is deprecated on 2027-01-15.
export function openSonioxWebSocket(apiKey: string, url = SONIOX_REALTIME_URL): WebSocket {
  return new WebSocket(url, {
    headers: { Authorization: `Bearer ${apiKey}` },
    handshakeTimeout: SONIOX_HANDSHAKE_TIMEOUT_MS,
    maxPayload: SONIOX_MAX_PAYLOAD_BYTES
  })
}

// Never sets translation so mixed-language speech stays in the languages spoken.
export function sonioxStreamConfig(
  language?: string,
  terms: readonly string[] = []
): SonioxStreamConfig {
  return {
    model: SONIOX_REALTIME_MODEL,
    audio_format: 'pcm_s16le',
    sample_rate: CLOUD_TRANSCRIPTION_SAMPLE_RATE,
    num_channels: 1,
    enable_endpoint_detection: true,
    enable_language_identification: true,
    ...(language ? { language_hints: [language] } : {}),
    ...(terms.length > 0 ? { context: { terms: [...terms] } } : {})
  }
}

export function parseSonioxFrame(raw: RawData): SonioxFrame | null {
  try {
    const text =
      typeof raw === 'string'
        ? raw
        : Buffer.isBuffer(raw)
          ? raw.toString('utf8')
          : Buffer.concat(Array.isArray(raw) ? raw : [Buffer.from(raw)]).toString('utf8')
    const parsed = sonioxFrameSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function isSonioxControlToken(text: string): boolean {
  return CONTROL_TOKEN_RE.test(text)
}

export function isSonioxKeyRefusalCode(code: number | string | undefined): boolean {
  const numeric = typeof code === 'string' ? Number(code) : code
  return numeric === 401 || numeric === 402 || numeric === 403
}

export function sonioxHttpStatusFromError(error: unknown): number | undefined {
  const message = error instanceof Error ? error.message : String(error)
  const match = HTTP_STATUS_RE.exec(message)
  return match ? Number(match[1]) : undefined
}

export function sonioxErrorMessage(
  code: number | string | undefined,
  message: string | undefined,
  apiKey = ''
): string {
  const numeric = typeof code === 'string' ? Number(code) : code
  const sanitized = message ? sanitizeOpenAiTranscriptionErrorMessage(message, apiKey) : ''
  if (numeric === 401 || numeric === 403) {
    return sanitized || 'Soniox rejected this API key.'
  }
  if (numeric === 402) {
    return sanitized || 'Soniox account has insufficient balance or quota.'
  }
  if (sanitized) {
    return sanitized.startsWith('Soniox') ? sanitized : `Soniox transcription failed: ${sanitized}`
  }
  return numeric !== undefined
    ? `Soniox transcription failed (error ${numeric}).`
    : 'Soniox transcription failed.'
}

export function encodePcm16Le(samples: Float32Array): Buffer {
  const buffer = Buffer.allocUnsafe(samples.length * 2)
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i]
    const clamped = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0
    const value = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff
    buffer.writeInt16LE(Math.round(value), i * 2)
  }
  return buffer
}

export function sonioxFinishTimeoutMs(unsentBytes: number): number {
  return SONIOX_FINISH_BASE_TIMEOUT_MS + Math.ceil(unsentBytes / SONIOX_UPLOAD_BYTES_PER_MS)
}

export function closeSonioxSocket(ws: WebSocket | null, terminate: boolean): void {
  if (!ws) {
    return
  }
  ws.removeAllListeners()
  ws.on('error', () => undefined)
  try {
    if (terminate || ws.readyState === WebSocket.CONNECTING) {
      ws.terminate()
    } else if (ws.readyState === WebSocket.OPEN) {
      ws.close()
    }
  } catch {
    // Socket is already closing or closed.
  }
}
