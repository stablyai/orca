import type { BotCallStart, BotIncomingCall } from '../../shared/bots/bot-voice-call'

/** Desktop only: `orca bot call` rings this window; ended says it stopped ringing elsewhere; start
 *  says an accepted call's chat is shown here, so its call starts here. */
export type BotCallsApi = {
  onIncoming: (callback: (call: BotIncomingCall) => void) => () => void
  onEnded: (callback: (callId: string) => void) => () => void
  onStart: (callback: (start: BotCallStart) => void) => () => void
}
