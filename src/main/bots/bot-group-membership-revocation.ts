import {
  botGroupRoomMembers,
  type BotGroup,
  type BotGroupMember
} from '../../shared/bots/bot-group'
import {
  getKeyedSerializedQueueTail,
  runKeyedSerializedOperation
} from '../../shared/concurrency/keyed-serialized-operations'
import type { indexFrozenBotGroupJournal } from './bot-group-frozen-turn-items'
import type { BotGroupRuntime } from './bot-group-runtime'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

// The main room queue may be waiting for this same session to close. Keep session close outside this queue.
type MembershipQueues = {
  writes: Map<string, Promise<void>>
  retiring: Map<string, Promise<void>>
}
const membershipWrites = new WeakMap<BotGroupRuntime, MembershipQueues>()

function membershipQueues(groups: BotGroupRuntime): MembershipQueues {
  let queues = membershipWrites.get(groups)
  if (!queues) {
    queues = { writes: new Map(), retiring: new Map() }
    membershipWrites.set(groups, queues)
  }
  return queues
}

function writeMembership<T>(
  groups: BotGroupRuntime,
  groupId: string,
  write: () => T | Promise<T>
): Promise<T> {
  return runKeyedSerializedOperation(membershipQueues(groups).writes, groupId, () =>
    Promise.resolve(write())
  )
}

export async function commitBotGroupProvider<T>(
  groups: BotGroupRuntime,
  sessionId: string,
  write: () => Promise<T>
): Promise<T | null> {
  const owner = groups.store.memberOf(sessionId)
  if (!owner) {
    return null
  }
  const { retiring } = membershipQueues(groups)
  while (retiring.has(sessionId)) {
    await retiring.get(sessionId)
  }
  return writeMembership<T | null>(groups, owner.group.id, () => {
    const current = groups.store.memberOf(sessionId)
    return current?.group.id === owner.group.id && current.member.botId === owner.member.botId
      ? write()
      : null
  })
}

export function commitBotGroupDeletion(groups: BotGroupRuntime, group: BotGroup): Promise<void> {
  return writeMembership(groups, group.id, () => {
    groups.store.deleteGroup(group.id)
    groups.untrackHomeFolderId?.(group.folderWorkspaceId)
    publishMembershipRevocation(botGroupRoomMembers(group).flat())
  })
}

export async function commitBotGroupRetirement(
  groups: BotGroupRuntime,
  group: BotGroup,
  leaving: readonly BotGroupMember[],
  freeze: () => Promise<ReadonlyMap<string, ReturnType<typeof indexFrozenBotGroupJournal>>>
): Promise<void> {
  // The room queue orders removals. Only departing sessions wait for the journal snapshots.
  const { writes, retiring } = membershipQueues(groups)
  const done = Promise.withResolvers<void>()
  for (const { sessionId } of leaving) {
    retiring.set(sessionId, done.promise)
  }
  try {
    await getKeyedSerializedQueueTail(writes, group.id)
    const frozen = await freeze()
    groups.store.transaction(() => {
      groups.store.put(group)
      for (const message of groups.store.messages(group.id, Number.MAX_SAFE_INTEGER)) {
        const retired = message.turns.filter((turn) => frozen.has(turn.sessionId))
        if (retired.length === 0) {
          continue
        }
        // A retired turn is owed nothing more, so its pending send goes with it.
        groups.store.delivered(retired.map((turn) => turn.operationId))
        groups.store.update({
          ...message,
          turns: message.turns.map((turn) => {
            const read = frozen.get(turn.sessionId)
            if (!read) {
              return turn
            }
            const { items: frozenItems, ...continuation } = read(
              turn.operationId,
              turn.workerDispatchIds
            )
            return { ...turn, ...continuation, revoked: true, frozenItems }
          })
        })
      }
    })
    publishMembershipRevocation(leaving)
  } finally {
    for (const { sessionId } of leaving) {
      retiring.delete(sessionId)
    }
    done.resolve()
  }
}

/** Membership is already gone: readers of these sessions lose their exact commands now, whether
 *  or not the conversation is loaded, without waiting on the best-effort close. */
function publishMembershipRevocation(members: readonly BotGroupMember[]): void {
  // No installed host means no structured readers to tell.
  const host = getStructuredAgentSessionHost()
  for (const { sessionId } of members) {
    host?.publishBackgroundTasks(sessionId)
  }
}
