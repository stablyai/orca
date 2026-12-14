// A usage-limited look a later look superseded (see `supersededLimitedLooks`) is closed like a replaced
// Home Chat: Orca no longer continues it, and no client shows its stop on the bot.
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { chatIsIdle } from '../external-conversations/external-conversation-chat'

class SupersededLookNoLongerClosable extends Error {}

function isClosableSupersededLook(host: StructuredAgentSessionHost, sessionId: string): boolean {
  const { store } = host.deps
  // One someone continued and is still running ends on its own; the next look closes it.
  return (
    Boolean(store.getConversation(sessionId)) &&
    store.isSessionInBackground(sessionId) &&
    chatIsIdle(host, sessionId)
  )
}

export async function closeSupersededLook(
  host: StructuredAgentSessionHost,
  sessionId: string
): Promise<void> {
  if (!isClosableSupersededLook(host, sessionId)) {
    return
  }
  try {
    await host.setSessionTabVisibility(sessionId, false, undefined, {
      check: () => {
        if (!isClosableSupersededLook(host, sessionId)) {
          throw new SupersededLookNoLongerClosable()
        }
      }
    })
  } catch (error) {
    if (error instanceof SupersededLookNoLongerClosable) {
      return
    }
    throw error
  }
}

/** Closes each look, so one that fails to close leaves the rest still closed. */
export async function closeSupersededLooks(
  host: StructuredAgentSessionHost,
  sessionIds: readonly string[]
): Promise<void> {
  for (const sessionId of sessionIds) {
    await closeSupersededLook(host, sessionId).catch((error: unknown) => {
      console.warn('[bots] could not close a superseded look', error)
    })
  }
}
