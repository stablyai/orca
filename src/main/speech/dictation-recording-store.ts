import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  CLOUD_DICTATION_MAX_SECONDS,
  DICTATION_SAMPLE_RATE
} from '#shared/rpc-contract/speech/speech-params'
import { hasErrorCode } from '#shared/errors/errno-code'
import { encodePcm16Wav } from './pcm16-wav'

// The renderer keeps at most ten minutes of 16 kHz float audio.
const MAX_BYTES =
  CLOUD_DICTATION_MAX_SECONDS * DICTATION_SAMPLE_RATE * Float32Array.BYTES_PER_ELEMENT
const MAX_TEXT_LENGTH = 100_000

const pad = (value: number, width = 2): string => String(value).padStart(width, '0')

function localStamp(at: Date): string {
  const day = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
  const time = `${pad(at.getHours())}-${pad(at.getMinutes())}-${pad(at.getSeconds())}`
  return `${day}_${time}-${pad(at.getMilliseconds(), 3)}`
}

/** Writes 16 kHz mono float samples, sent as bytes, to a new WAV with the text beside it. */
export async function saveDictationRecording(
  directory: string,
  bytes: unknown,
  text: unknown,
  at = new Date()
): Promise<void> {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength === 0 ||
    bytes.byteLength > MAX_BYTES ||
    bytes.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0 ||
    typeof text !== 'string' ||
    text.length > MAX_TEXT_LENGTH
  ) {
    throw new Error('Invalid dictation recording')
  }
  // A pooled Buffer can start off a float boundary.
  const aligned =
    bytes.byteOffset % Float32Array.BYTES_PER_ELEMENT === 0 ? bytes : new Uint8Array(bytes)
  const samples = new Float32Array(
    aligned.buffer,
    aligned.byteOffset,
    aligned.byteLength / Float32Array.BYTES_PER_ELEMENT
  )
  const wav = encodePcm16Wav([samples], DICTATION_SAMPLE_RATE)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const stamp = localStamp(at)
  for (let attempt = 1; ; attempt += 1) {
    const stem = join(directory, attempt === 1 ? stamp : `${stamp}_${attempt}`)
    try {
      await writeFile(`${stem}.wav`, wav, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (hasErrorCode(error, 'EEXIST')) {
        continue
      }
      throw error
    }
    if (text) {
      await writeFile(`${stem}.txt`, text, { flag: 'wx', mode: 0o600 })
    }
    return
  }
}
