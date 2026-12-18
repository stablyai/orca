export const VOICE_CALL_END_OF_TURN_SILENCE_MS = 1300
// A turn that never pauses (a noisy room) still goes out instead of listening forever.
export const VOICE_CALL_MAX_TURN_MS = 60_000

/** True once the caller spoke since listening began and has then been quiet long enough. */
export function voiceCallTurnEnded({
  listenStartedAt,
  lastSpeechAt,
  now
}: {
  listenStartedAt: number
  lastSpeechAt: number
  now: number
}): boolean {
  if (lastSpeechAt <= listenStartedAt) {
    return false
  }
  return (
    now - lastSpeechAt >= VOICE_CALL_END_OF_TURN_SILENCE_MS ||
    now - listenStartedAt >= VOICE_CALL_MAX_TURN_MS
  )
}
