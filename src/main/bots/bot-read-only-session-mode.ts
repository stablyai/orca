import type { ReadOnlySessionMode } from './bot-look-around-policy'

export function readOnlySessionMode(
  runs: { botOfLook(id: string): string | null; botOfTidyUp(id: string): string | null },
  sessionId: string
): ReadOnlySessionMode | null {
  return runs.botOfLook(sessionId) !== null
    ? 'look-around'
    : runs.botOfTidyUp(sessionId) !== null
      ? 'reply-only'
      : null
}
