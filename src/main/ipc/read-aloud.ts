import type { ReadAloudLanguage, ReadAloudVoice } from '#shared/speech/speech-types'
import type { Store } from '../persistence/loading-store/store'
import { readAloud, stopReadAloud } from '../speech/read-aloud/read-aloud-service'
import { readAloudVoices } from '../speech/read-aloud/read-aloud-voices'
import { getSpeechModelManager } from '../speech/speech-runtime-service'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { abortWhenRendererGone } from './renderer-requests/renderer-lifetime-abort'

export function registerReadAloudHandlers(store: Store, ipc: IpcHandleRegistrar): void {
  ipc.handle('speech:getReadAloudVoices', (): Promise<ReadAloudVoice[]> => {
    const models = getSpeechModelManager(store)
    return Promise.all(
      readAloudVoices().map(async ({ id, language, sizeBytes }) => ({
        ...(await models.getModelState(id)),
        language,
        sizeBytes
      }))
    )
  })

  ipc.handle(
    'speech:readAloud',
    async (event, language: ReadAloudLanguage, text: string, readingId: string) => {
      const voice = readAloudVoices().find((offered) => offered.language === language)
      if (!voice) {
        throw new Error('Kyutai publishes no Pocket TTS build for this computer.')
      }
      const renderer = abortWhenRendererGone(event.sender)
      try {
        return await readAloud({
          owner: event.sender.id,
          text,
          engine: voice.engine,
          voiceDir: getSpeechModelManager(store).getModelDir(voice.id),
          signal: renderer.signal,
          onSamples: (samples) => {
            if (!renderer.signal.aborted) {
              event.sender.send('speech:readAloudAudio', { readingId, samples })
            }
          }
        })
      } finally {
        renderer.dispose()
      }
    }
  )

  // A window that another one silenced must not stop the other's reading.
  ipc.handle('speech:stopReadAloud', (event) => stopReadAloud(event.sender.id))
}
