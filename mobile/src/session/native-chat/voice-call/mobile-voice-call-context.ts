import { createContext } from 'react'
import type { MobileDictationCallSink } from '../../../dictation/mobile-dictation-host-context'
import type { MobileVoiceCallSession, MobileVoiceCallState } from './mobile-voice-call-session'

/** The session screen's way to open its mic for a call turn; false when dictation can't start. */
export const MobileVoiceCallMicContext = createContext<
  ((sink: MobileDictationCallSink) => boolean) | null
>(null)

export type MobileVoiceCall = MobileVoiceCallState &
  Pick<MobileVoiceCallSession, 'start' | 'end' | 'toggleMute' | 'skipSpeaking'>

/** Null where the open chat can't hold a call. */
export const MobileVoiceCallContext = createContext<MobileVoiceCall | null>(null)
