import { basename, dirname, join } from 'node:path'
import type { NativeChatMessage } from '../../shared/native-chat/native-chat-types'
import { readVibePointer } from './vibe-stored-projection'
import { readVibeStoredHistory } from './vibe-stored-history'
import { vibeHistoryMessages } from './vibe-history-messages'

export async function readVibeTranscript(
  path: string,
  sessionId: string,
  signal?: AbortSignal
): Promise<NativeChatMessage[]> {
  if (basename(path) === 'listing-summary.json') {
    path = join(dirname(path), 'CURRENT')
  }
  if (basename(path) !== 'CURRENT') {
    throw new Error('Invalid Vibe transcript locator')
  }
  const pointer = await readVibePointer(dirname(path), signal)
  if (pointer.session_id !== sessionId) {
    throw new Error('Vibe transcript belongs to another session')
  }
  return vibeHistoryMessages(await readVibeStoredHistory(dirname(path), sessionId, signal))
}
