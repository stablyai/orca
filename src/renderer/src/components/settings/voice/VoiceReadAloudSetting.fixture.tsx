import type { ReadAloudVoice } from '#shared/speech/speech-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { VoiceReadAloudSetting } from './VoiceReadAloudSetting'

const offered = (state: Pick<ReadAloudVoice, 'status' | 'progress'>) =>
  defineFixture({
    width: 640,
    setup: () => {
      window.api.speech.getReadAloudVoices = async () => [
        { id: 'en', language: 'en', sizeBytes: 234_111_468, ...state }
      ]
    },
    render: () => <VoiceReadAloudSetting />
  })

export const available = offered({ status: 'not-downloaded' })
export const downloading = offered({ status: 'downloading', progress: 0.4 })
export const downloaded = offered({ status: 'ready' })
