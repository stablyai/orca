// A pinned bot chat is never closed automatically, whatever the reason: every automatic close asks here.
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

type PinReader = Partial<Pick<OrcaRuntimeService, 'getExistingOrchestrationDb'>> &
  Pick<OrcaRuntimeService, 'getOrchestrationDb'>

function placementsDb(runtime: PinReader) {
  return runtime.getExistingOrchestrationDb
    ? runtime.getExistingOrchestrationDb()
    : runtime.getOrchestrationDb()
}

/** Whether any of `ids` (the chat's root, live session and asked id) is pinned. An unreadable
 *  database keeps the chat: a close it skips now runs on a later pass. */
export function botChatPinnedAgainstAutoClose(
  runtime: PinReader,
  botId: string,
  ids: Iterable<string>
): boolean {
  try {
    const db = placementsDb(runtime)
    return db ? db.isBotChatPinned(botId, [...ids]) : false
  } catch {
    return true
  }
}

/** One read of a pass's pinned chats per bot, so a sweep skips them before they count toward its bound. */
export function createBotChatPinLookup(
  runtime: PinReader
): (botId: string, ids: readonly string[]) => boolean {
  const byBot = new Map<string, ReadonlySet<string> | null>()
  return (botId, ids) => {
    let pinned = byBot.get(botId)
    if (pinned === undefined) {
      try {
        const db = placementsDb(runtime)
        pinned = db ? db.listPinnedBotChats(botId) : new Set()
      } catch {
        pinned = null
      }
      byBot.set(botId, pinned)
    }
    return pinned === null || ids.some((id) => pinned.has(id))
  }
}

/** The bot's pinned chats for a chats-tree read; an unreadable table shows none pinned. */
export function pinnedBotChatsForRead(
  db: () => OrchestrationDb,
  botId: string
): ReadonlySet<string> {
  try {
    return db().listPinnedBotChats(botId)
  } catch {
    return new Set()
  }
}
