import { setTimeout as sleep } from 'node:timers/promises'
import { pendingBotWorkResume } from '../runtime/construction/bot-work-allowed'
import { isTransientSqliteContention } from '../sqlite/sqlite-read-failure'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'
import type { BotGroupReplyIntent } from '../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import type { BotGroupRuntime } from './bot-group-runtime'

/** Keep an idempotent write on the database that captured it, even across a quit veto. */
export async function retryBotGroupWrite<T>(
  groups: BotGroupRuntime,
  write: (retry: boolean) => T
): Promise<T | undefined> {
  let delay = 0
  while (!isHostShuttingDown() && groups.ownsDatabase()) {
    // The first write journals already accepted work even during a vetoable quit.
    const resume = delay > 0 && pendingBotWorkResume(groups.runtime)
    if (resume) {
      await resume
      continue
    }
    try {
      return write(delay > 0)
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (!isTransientSqliteContention(error) && !isTransientSqliteContention(code)) {
        throw error
      }
      delay = Math.min(delay ? delay * 2 : 50, 30_000)
      await sleep(delay, undefined, { ref: false })
    }
  }
  return undefined
}

export function reserveLiveReply(groups: BotGroupRuntime, original: BotGroupReplyIntent) {
  return retryBotGroupWrite(groups, (retry) => {
    if (retry) {
      const member = groups.store.memberOf(original.sessionId)
      if (member?.group.id !== original.groupId || member.threadId !== original.threadId) {
        return undefined
      }
    }
    return groups.store.reserveReplyIntent(original)
  })
}
