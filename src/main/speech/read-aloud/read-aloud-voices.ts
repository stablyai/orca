import type { ReadAloudLanguage, SpeechModelDownloadFile } from '#shared/speech/speech-types'
import type { SpeechModelDownload } from '../model-download-catalog'
import { readAloudEngine, type ReadAloudEngine } from './read-aloud-engine'

const WEIGHTS = 'https://huggingface.co/kyutai/pocket-tts-without-voice-cloning/resolve'
// The commit of the engine release in read-aloud-engine.ts.
const CONFIGS =
  'https://raw.githubusercontent.com/kyutai-labs/pocket-tts/5d508edee5daec438dbbed2c5714b55aaa49f751/pocket_tts/config'

/** Kyutai Pocket TTS. The weights and Alba Mackenna's recording are CC-BY-4.0. */
const VOICES: { language: ReadAloudLanguage; id: string; files: SpeechModelDownloadFile[] }[] = [
  {
    language: 'en',
    id: 'read-aloud-en-alba',
    files: [
      {
        name: 'config.yaml',
        url: `${CONFIGS}/english.yaml`,
        sizeBytes: 1678,
        sha256: '62ea4ddde7e4fa5f33fd79bb474c51fcfdbffb0553305fd8d444980217d85a3c'
      },
      {
        name: 'tokenizer.json',
        url: `${WEIGHTS}/00eac05ed3d16bdc3f6b5d598874019c34a89214/languages/english/tokenizer.json`,
        sizeBytes: 245_020,
        sha256: 'f498428e1eafee50492f7be13dc9bfafcfc12e508cd0eb1b01c92ecd5d8c6687'
      },
      {
        name: 'voice.safetensors',
        url: `${WEIGHTS}/0fc18535ef60b43603130f82832a2b6dbbe6b04b/languages/english/embeddings/alba.safetensors`,
        sizeBytes: 6_244_152,
        sha256: '5850f417028fb2bf6de31e5e395e56ee7a21ac0e52ef31aebd4a6a2847d72e9c'
      },
      {
        name: 'model.safetensors',
        url: `${WEIGHTS}/a7056f505a4a8ca72d8b5fb1440071d6f1a35739/languages/english/model.safetensors`,
        sizeBytes: 219_029_196,
        sha256: '4c56cbd171c63e8a26ea61f5d48b8a0cd8f3c51f4652c0ab9a19bfcced8c931d'
      }
    ]
  }
]

type ReadAloudVoiceDownload = SpeechModelDownload & {
  language: ReadAloudLanguage
  engine: ReadAloudEngine
  sizeBytes: number
}

/** Each voice downloads with the engine that speaks it, the 219 MB of weights last. Empty where no engine build runs. */
export function readAloudVoices(): ReadAloudVoiceDownload[] {
  const engine = readAloudEngine()
  if (!engine) {
    return []
  }
  return VOICES.map(({ language, id, files }) => {
    const downloadFiles = [engine.archive, ...files]
    return {
      language,
      engine,
      id,
      provider: 'local',
      downloadFiles,
      sizeBytes: downloadFiles.reduce((total, { sizeBytes }) => total + sizeBytes, 0)
    }
  })
}

export function findReadAloudVoice(modelId: string): SpeechModelDownload | undefined {
  return readAloudVoices().find(({ id }) => id === modelId)
}
