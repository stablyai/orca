import type { z } from 'zod'
import {
  botGroupRoom,
  type BotGroup,
  type BotGroupSetMainThread
} from '../../shared/bots/bot-group'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type { BotGroupRuntime } from './bot-group-runtime'

/** Sets which room opens by default for the group. Like a thread's title, it is no roster change,
 *  so the revision stays and posts composed before it still send. */
export function setBotGroupMainThread(
  groups: BotGroupRuntime,
  input: z.infer<typeof BotGroupSetMainThread>
): Promise<BotGroup> {
  return runKeyedSerializedOperation(groups.queues, input.groupId, async () => {
    const previous = groups.store.get(input.groupId)
    // Refuses a thread that is no longer in the group.
    botGroupRoom(previous, input.threadId)
    const { mainThreadId: _previousMain, ...rest } = previous
    const group: BotGroup = input.threadId ? { ...rest, mainThreadId: input.threadId } : rest
    groups.store.put(group)
    groups.changed(input.groupId)
    return group
  })
}
