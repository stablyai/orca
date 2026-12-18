export const VOICE_CALL_END_OF_TURN_SILENCE_MS = 1300
// A turn that never pauses (a noisy room) still goes out instead of listening forever.
export const VOICE_CALL_MAX_TURN_MS = 60_000

/** True once the caller spoke and has then been quiet long enough, or has spoken without a pause
 *  for VOICE_CALL_MAX_TURN_MS. Silence before the first word counts toward neither. */
export function voiceCallTurnEnded({
  speechStartedAt,
  lastSpeechAt,
  now
}: {
  /** When this turn's first speech was heard; null while the caller has not spoken yet. */
  speechStartedAt: number | null
  lastSpeechAt: number
  now: number
}): boolean {
  if (speechStartedAt === null) {
    return false
  }
  return (
    now - lastSpeechAt >= VOICE_CALL_END_OF_TURN_SILENCE_MS ||
    now - speechStartedAt >= VOICE_CALL_MAX_TURN_MS
  )
}
