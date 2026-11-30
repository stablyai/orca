import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import type { NativeChatFindOutcome } from '../../../shared/native-chat/find/native-chat-session-find'

const scans = new PrioritySemaphore(1)
let requested = 0

export async function withNativeChatFindAdmission(
  signal: AbortSignal | undefined,
  run: () => Promise<NativeChatFindOutcome>
): Promise<NativeChatFindOutcome> {
  signal?.throwIfAborted()
  if (requested >= 8) {
    return { error: 'Chat find is busy' }
  }
  requested++
  let release: (() => void) | undefined
  try {
    release = await scans.acquire(0, signal)
    signal?.throwIfAborted()
    return await run()
  } finally {
    release?.()
    requested--
  }
}
