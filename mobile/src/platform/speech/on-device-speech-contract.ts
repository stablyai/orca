import type {
  BridgeSpeechFinish,
  BridgeSpeechRead,
  BridgeSpeechStartResult,
  BridgeSpeechStatusResult
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-speech-verbs'

// The phone's own recognizer as dictation sees it, in the phone's language. Any rejection means "use the computer".
export type OnDeviceSpeech = {
  readonly status: () => Promise<BridgeSpeechStatusResult>
  readonly start: () => Promise<BridgeSpeechStartResult>
  readonly read: () => Promise<BridgeSpeechRead>
  // heardNothing: the recognizer itself returned blank text, not filler cleanup.
  readonly finish: () => Promise<BridgeSpeechFinish & { readonly heardNothing: boolean }>
  readonly cancel: () => void
}
