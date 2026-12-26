import { randomUUID } from 'node:crypto'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { newBotGroupSeatPermissions } from '../workspaces/bot-home-permission-sync'
import { closeSessions, startMembers } from './bot-group-member-sessions'
import { requireGroupBots } from './bot-group-membership'
import type { BotGroupRuntime } from './bot-group-runtime'
import { requireGroupThreadRoot } from './bot-group-thread-root'

/** Another room in the group: every current member on a fresh session, as a new chat starts. */
export function createBotGroupThread(
  groups: BotGroupRuntime,
  groupId: string,
  rootPostId?: string,
  /** A retried call names the thread its first attempt made. */
  threadId = `bot-group-thread-${randomUUID()}`
): Promise<{ group: BotGroup; threadId: string; existing?: true }> {
  return runKeyedSerializedOperation(groups.queues, groupId, async () => {
    const previous = groups.store.get(groupId)
    if (previous.members.length === 0) {
      throw new BotFailureError('groupEmptyBeforeThread')
    }
    const opened = previous.threads?.find(
      (thread) => thread.id === threadId || (rootPostId && thread.rootPostId === rootPostId)
    )
    if (opened) {
      return { group: previous, threadId: opened.id, existing: true as const }
    }
    const root = rootPostId ? requireGroupThreadRoot(groups, groupId, rootPostId) : {}
    const bots = requireGroupBots(
      groups,
      previous.members.map((member) => member.botId)
    )
    const permissions = newBotGroupSeatPermissions(groups.runtime)
    const members = await startMembers(groups, bots, permissions)
    const group: BotGroup = {
      ...previous,
      threads: [
        ...(previous.threads ?? []),
        { id: threadId, createdAt: Date.now(), members, ...root }
      ]
    }
    try {
      groups.store.put(group)
    } catch (error) {
      await closeSessions(groups, members)
      throw error
    }
    permissions.save()
    groups.changed()
    return { group, threadId }
  })
}
