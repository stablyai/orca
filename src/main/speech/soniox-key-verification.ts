import { CLOUD_TRANSCRIPTION_SAMPLE_RATE } from '../../shared/speech/dictation/dictation-finish-deadlines'
import { saveSonioxSpeechApiKey } from './soniox-api-key-store'
import {
  SONIOX_REALTIME_URL,
  closeSonioxSocket,
  isSonioxKeyRefusalCode,
  openSonioxWebSocket,
  parseSonioxFrame,
  sonioxErrorMessage,
  sonioxHttpStatusFromError,
  sonioxStreamConfig
} from './soniox-protocol'

const KEY_CHECK_TIMEOUT_MS = 10_000
const VERIFY_SILENCE_BYTES = Math.round(CLOUD_TRANSCRIPTION_SAMPLE_RATE * 0.1) * 2

/** Refuses keys Soniox rejects; offline or network timeouts still save, matching OpenAI behavior. */
export async function saveVerifiedSonioxSpeechApiKey(apiKey: string): Promise<void> {
  const trimmed = apiKey.trim()
  if (trimmed) {
    await verifySonioxSpeechApiKey(trimmed)
  }
  await saveSonioxSpeechApiKey(apiKey)
}

export function verifySonioxSpeechApiKey(apiKey: string, url = SONIOX_REALTIME_URL): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const ws = openSonioxWebSocket(apiKey, url)

    const finish = (error?: Error): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      closeSonioxSocket(ws, Boolean(error))
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    }

    const timer = setTimeout(() => finish(), KEY_CHECK_TIMEOUT_MS)
    timer.unref?.()

    ws.on('open', () => {
      try {
        ws.send(JSON.stringify(sonioxStreamConfig()))
        ws.send(Buffer.alloc(VERIFY_SILENCE_BYTES))
        ws.send('')
      } catch {
        finish()
      }
    })

    ws.on('message', (raw) => {
      const frame = parseSonioxFrame(raw)
      if (!frame) {
        return
      }
      if (frame.error_code !== undefined || frame.error_message !== undefined) {
        if (isSonioxKeyRefusalCode(frame.error_code)) {
          finish(new Error(sonioxErrorMessage(frame.error_code, frame.error_message, apiKey)))
        } else {
          finish()
        }
        return
      }
      if (frame.finished) {
        finish()
      }
    })

    ws.on('error', (error) => {
      const status = sonioxHttpStatusFromError(error)
      if (isSonioxKeyRefusalCode(status)) {
        finish(new Error(sonioxErrorMessage(status, undefined, apiKey)))
        return
      }
      finish()
    })

    ws.on('close', () => finish())
  })
}
