import { createMicrophoneScreenLock } from '../audio-capture/microphone-screen-lock'

let sentinel: WakeLockSentinel | null = null

/** A locked screen suspends the app, which would end a voice call mid-reply. */
export const voiceCallScreenLock = createMicrophoneScreenLock(
  {
    activate: async () => {
      sentinel = (await navigator.wakeLock?.request('screen')) ?? null
    },
    deactivate: async () => {
      await sentinel?.release()
      sentinel = null
    }
  },
  'orca.voice-call'
)
