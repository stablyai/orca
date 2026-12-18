import type { BotIncomingCall } from '../../shared/bots/bot-voice-call'

/** Desktop only: `orca bot call` rings this window; ended says it stopped ringing elsewhere. */
export type BotCallsApi = {
  onIncoming: (callback: (call: BotIncomingCall) => void) => () => void
  onEnded: (callback: (callId: string) => void) => () => void
}
