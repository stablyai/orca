import { randomUUID } from 'node:crypto'
import { botGroupRoom, type BotGroup } from '#shared/bots/groups/bot-group'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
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
      const current = groups.store.get(group.id)
      if (roomId && roomId !== group.id) {
        botGroupRoom(current, roomId)
      }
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

/** Closes host-owned room tabs for a deleted thread; callers already hold the room queue.
 *  When the deleted thread is the workspace's only open tab, opens the main room first so
 *  host layout frames never leave the group's workspace empty. */
export async function closeGroupRoomTabs(
  groups: BotGroupRuntime,
  group: Pick<BotGroup, 'id' | 'folderWorkspaceId'>,
  threadId: string
): Promise<void> {
  const workspace = folderWorkspaceKey(group.folderWorkspaceId)
  const tabs =
    groups.runtime.parts.sessions?.getWorkspaceSessionForWorktree?.(workspace)?.unifiedTabs?.[
      workspace
    ] ?? []
  const tabIds = tabs
    .filter((tab) => tab.contentType === 'room' && tab.entityId === threadId)
    .map((tab) => tab.id)
  if (tabIds.length === 0 || !groups.runtime.parts.layout?.applyLayoutCommand) {
    return
  }
  const hasOtherTabs = tabs.some(
    (tab) => !(tab.contentType === 'room' && tab.entityId === threadId)
  )
  if (!hasOtherTabs) {
    try {
      const reply = await groups.runtime.parts.layout.applyLayoutCommand({
        type: 'openRoomTab',
        workspace,
        tabId: randomUUID(),
        botGroupId: group.id
      })
      if (!reply.ok) {
        console.warn('[bot-groups] opening main room tab after thread delete refused:', reply.code)
      }
    } catch (error) {
      console.warn('[bot-groups] opening main room tab after thread delete failed:', error)
    }
  }
  for (const tabId of tabIds) {
    try {
      const reply = await groups.runtime.parts.layout.applyLayoutCommand({
        type: 'closeTabs',
        workspace,
        tabIds: [tabId],
        force: true
      })
      if (!reply.ok && reply.code !== 'tab_not_found' && reply.code !== 'workspace_not_found') {
        console.warn('[bot-groups] closing deleted thread tab refused:', reply.code)
      }
    } catch (error) {
      console.warn('[bot-groups] closing deleted thread tab failed:', error)
    }
  }
}
