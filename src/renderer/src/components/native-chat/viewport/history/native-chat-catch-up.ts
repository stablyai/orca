import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'

/** The live chat's newest rows are still on their way, or an attempt to get them failed; null once current. */
export type NativeChatCatchUp = 'waiting' | 'failed' | null

/** An older window pages on its own, so only the live chat catches up. */
export function nativeChatCatchUp(
  session: Pick<
    NativeChatLiveSession,
    'readCurrent' | 'readPhase' | 'catchUpFailed' | 'returnToLive'
  >
): NativeChatCatchUp {
  if (session.readCurrent !== false || session.returnToLive !== undefined) {
    return null
  }
  return session.catchUpFailed || session.readPhase === 'error' ? 'failed' : 'waiting'
}
