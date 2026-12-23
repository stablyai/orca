import { subscribeToIpc } from '../subscribe-to-ipc'
import {
  VOICE_CALL_EVENT_CHANNEL,
  isVoiceCallEvent
} from '../../../shared/voice-call/voice-call-types'
import type { PreloadApi } from '../../api-types'

export const voiceCallApi = {
  onEvent: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, event: unknown): void => {
      if (isVoiceCallEvent(event)) {
        callback(event)
      }
    }
    return subscribeToIpc(VOICE_CALL_EVENT_CHANNEL, listener)
  }
} satisfies PreloadApi['voiceCall']
