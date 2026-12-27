import { randomUUID } from 'node:crypto'
import type { BotGroup } from '../../../shared/bots/groups/bot-group'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { BotGroupRuntime } from './bot-group-runtime'

export type BotGroupRoomTabOptions = { openTab?: boolean }

/** Opens the room tab in the host layout so desktop sees mobile/remote-created topics live and across restarts. */
export function openGroupRoomTabs(
  groups: BotGroupRuntime,
  group: Pick<BotGroup, 'id' | 'folderWorkspaceId'>,
  roomId?: string
): Promise<void> {
  return runKeyedSerializedOperation(groups.queues, group.id, async () => {
    try {
      groups.store.get(group.id)
    } catch {
      return
    }
    const workspace = folderWorkspaceKey(group.folderWorkspaceId)
    const rooms: string[] = []
    if (!roomId || roomId === group.id) {
      rooms.push(group.id)
    } else {
      const hasTabs =
        (groups.runtime.parts.sessions.getWorkspaceSessionForWorktree(workspace)?.unifiedTabs?.[
          workspace
        ]?.length ?? 0) > 0
      if (!hasTabs) {
        rooms.push(group.id)
      }
      rooms.push(roomId)
    }
    for (const botGroupId of rooms) {
      try {
        const reply = await groups.runtime.parts.layout.applyLayoutCommand({
          type: 'openRoomTab',
          workspace,
          tabId: randomUUID(),
          botGroupId
        })
        if (!reply.ok) {
          console.warn('[bot-groups] opening room tab refused:', reply.code)
          return
        }
      } catch (error) {
        console.warn('[bot-groups] opening room tab failed:', error)
        return
      }
    }
  })
}
