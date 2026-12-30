import { setTimeout as sleep } from 'node:timers/promises'
import { pendingBotWorkResume } from '../../runtime/construction/bot-work-allowed'
import { isTransientSqliteContention } from '../../sqlite/sqlite-read-failure'
import { isHostShuttingDown } from '../../host/host-shutdown-state'
import type { BotGroupReplyIntent } from '../../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import type { BotGroupRuntime } from './bot-group-runtime'

export function isGroupStorageBusy(error: unknown): boolean {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return isTransientSqliteContention(error) || isTransientSqliteContention(code)
}

/** Keep an idempotent write on the database that captured it, even across a quit veto. */
export async function retryBotGroupWrite<T>(
  groups: Pick<BotGroupRuntime, 'runtime' | 'ownsDatabase'>,
  write: (retry: boolean) => T | Promise<T>,
  shouldRetry = isGroupStorageBusy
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
      return await write(delay > 0)
    } catch (error) {
      if (!shouldRetry(error)) {
        throw error
      }
      delay = Math.min(delay ? delay * 2 : 50, 30_000)
      await sleep(delay, undefined, { ref: false })
    }
  }
  return undefined
}

export type ReplyOwnerVerified = (
  groups: BotGroupRuntime,
  group: { id: string; folderWorkspaceId: string },
  endedAt: number,
  retry: boolean
) => void

export function reserveLiveReply(
  groups: BotGroupRuntime,
  sessionId: string,
  turnId: string,
  verified?: ReplyOwnerVerified
) {
  const position = groups.store.captureReply()
  let original: BotGroupReplyIntent | undefined
  let owner: ReturnType<typeof groups.store.memberOf> = null
  return retryBotGroupWrite(groups, (retry) => {
    const { endedAt, reply, before } = position()
    const member = groups.store.memberOf(sessionId)
    if (
      !member ||
      (owner && (member.group.id !== owner.group.id || member.threadId !== owner.threadId))
    ) {
      return
    }
    owner = member
    const {
      group: { id: groupId },
      threadId
    } = member
    original ??= {
      groupId,
      threadId,
      sessionId,
      turnId,
      reply,
      endedAt,
      after: groups.store.messages(groupId, 1, before)[0]?.sequence ?? 0
    }
    const intent = groups.store.reserveReplyIntent(original)
    // Only once it is kept: a read in between would find nothing unread and clear the mark.
    verified?.(groups, member.group, endedAt, retry)
    return intent
  })
}
