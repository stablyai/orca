import { open } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import {
  readWhisperModelFileFormat,
  WHISPER_MODEL_FILE_HEADER_BYTES,
  type WhisperModelFileFailure,
  type WhisperModelFileProbe
} from '../../shared/speech/models/whisper-model-file'
import type { SttRecognizerModelInfo } from './stt-recognizer'
import type { SpawnSttWorkerProcess } from './stt-worker-process'
import { initializeSttWorker, waitForSttWorkerReady } from './stt-worker-startup'

// A first load compiles GPU kernels and reads ~1 GB, and the CPU fallback can retry it once.
const PROBE_LOAD_TIMEOUT_MS = 120_000

type ProbeArgs = {
  spawnWorker: SpawnSttWorkerProcess
  speechModulesDir: string
  path: string
  /** The engine language dictation would ask for; undefined = auto-detect, which any Whisper does. */
  language: string | undefined
}

/**
 * Loads the file in a speech process of its own, the way dictation would, so a file is only saved once
 * the engine has really read it. The process exits after, so the loaded model in use is left alone.
 */
export async function probeWhisperModelFile({
  spawnWorker,
  speechModulesDir,
  path,
  language
}: ProbeArgs): Promise<WhisperModelFileProbe> {
  let header: Uint8Array
  try {
    header = await readFileStart(path, WHISPER_MODEL_FILE_HEADER_BYTES)
  } catch {
    return { reason: 'unreadable' }
  }
  if (!readWhisperModelFileFormat(header)) {
    return { reason: 'unreadable' }
  }

  const worker = spawnWorker()
  const loaded: { model: SttRecognizerModelInfo | null } = { model: null }
  const onMessage = (message: { type?: string; model?: SttRecognizerModelInfo }): void => {
    if (message?.type === 'ready' && message.model) {
      loaded.model = message.model
    }
  }
  worker.on('message', onMessage)
  try {
    const ready = waitForSttWorkerReady(worker, PROBE_LOAD_TIMEOUT_MS)
    initializeSttWorker(worker, {
      speechModulesDir,
      modelDir: dirname(path),
      files: [basename(path)],
      sampleRate: 16000,
      language
    })
    await ready
  } catch (error) {
    return { reason: 'load-failed', error: error instanceof Error ? error.message : String(error) }
  } finally {
    worker.off('message', onMessage)
    void worker.terminate()
  }
  return (
    whisperModelFileMismatch(loaded.model, language) ?? { languages: loaded.model?.languages ?? [] }
  )
}

/** null when the loaded model is a Whisper that transcribes the language. */
export function whisperModelFileMismatch(
  model: SttRecognizerModelInfo | null,
  language: string | undefined
): WhisperModelFileFailure | null {
  if (model?.arch !== 'whisper') {
    return { reason: 'not-whisper' }
  }
  if (language && !model.languages.includes(language)) {
    return { reason: 'language', language }
  }
  return null
}

async function readFileStart(path: string, bytes: number): Promise<Uint8Array> {
  const file = await open(path, 'r')
  try {
    const buffer = new Uint8Array(bytes)
    const { bytesRead } = await file.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}
