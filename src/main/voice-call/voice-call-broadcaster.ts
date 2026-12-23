import { BrowserWindow } from 'electron'
import { VOICE_CALL_EVENT_CHANNEL } from '../../shared/voice-call/voice-call-types'
import { voiceCallService } from './voice-call-service'

let wired = false

/** Forwards call events to every open desktop window; paired clients can read state via RPC. */
export function ensureVoiceCallBroadcast(): void {
  if (wired) {
    return
  }
  wired = true
  voiceCallService.subscribe((event) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(VOICE_CALL_EVENT_CHANNEL, event)
      }
    }
  })
}
