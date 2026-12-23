import type { VoiceCallEvent } from '../../../shared/voice-call/voice-call-types'

export type VoiceCallApi = {
  /** Desktop only: listen for main-process call lifecycle broadcasts. */
  onEvent: (callback: (event: VoiceCallEvent) => void) => () => void
}
