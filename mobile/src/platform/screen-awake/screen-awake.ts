import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import { createMicrophoneScreenLock } from '../audio-capture/microphone-screen-lock'

/** A locked screen suspends the app, which would end a voice call mid-reply. */
export const voiceCallScreenLock = createMicrophoneScreenLock(
  { activate: activateKeepAwakeAsync, deactivate: (tag) => deactivateKeepAwake(tag) },
  'orca.voice-call'
)
