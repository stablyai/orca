// A usage-limited look a later look superseded (see `supersededLimitedLooks`) is closed like a replaced
// Home Chat: Orca no longer continues it, and no client shows its stop on the bot.
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { orchestrationMailNotice } from '../../../shared/agent-session/journal/agent-session-message-source'
import { chatIsIdle } from '../../external-conversations/external-conversation-chat'
import { journalSqlReads } from '../../native-chat/agent-session-journal/journal-sql-reads'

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

/** A send or question the published status does not show yet, or a person's queued message the limit
 *  holds: closing would strand it. Reader-pool reads keep an unloaded chat unloaded. */
async function hasWaitingInput(
  host: StructuredAgentSessionHost,
  sessionId: string
): Promise<boolean> {
  const reads = journalSqlReads(host.deps.journalDatabase.readers, sessionId)
  const [work, pending, queue] = await Promise.all([
    host.currentWork(sessionId),
    reads.pendingSubmissions(),
    reads.queue({ kind: 'list', facts: { reopenFloor: null } })
  ])
  return (
    work?.hasActionablePrompt() === true ||
    pending.length > 0 ||
    queue.kind !== 'list' ||
    queue.cards.some((card) => !orchestrationMailNotice(card.body.from))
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
    // The chat's lane: no send lands between the read and the close.
    await host.serialize(sessionId, async () => {
      if (await hasWaitingInput(host, sessionId)) {
        return
      }
      await host.tabs.setSessionTabVisibility(sessionId, false, undefined, {
        check: () => {
          if (!isClosableSupersededLook(host, sessionId)) {
            throw new SupersededLookNoLongerClosable()
          }
        }
      })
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
