import { useEffect } from 'react'
import { toast } from 'sonner'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { BotRef } from '@/lib/bot-hosts'
import type { GroupRoomSource } from '#shared/window-ownership/bot-open-request'
import {
  type NativeChatViewTab,
  useNativeChatViewState,
  writeNativeChatViewMemory
} from '@/components/native-chat/pane/ownership/native-chat-view-memory'
import { openBotGroup, roomTab, roomTabIsElsewhere } from '@/lib/bot-group-catalog'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { botErrorMessage } from '../core/bot-presentation'
import type { GroupArtifact } from './bot-group-artifacts'

// A detached tab can receive the jump before its group catalog arrives.
function sourceKey(group: BotRef, roomId: string, workspace: string) {
  return `bot-group-artifact-source:${JSON.stringify([group.hostId, group.id, roomId, workspace])}`
}

export function rememberGroupSource(
  tab: NativeChatViewTab,
  group: BotRef,
  roomId: string,
  source: GroupRoomSource
) {
  writeNativeChatViewMemory(tab, sourceKey(group, roomId, tab.worktreeId), source, 1)
}

export function useGroupArtifactSource(
  group: BotGroup | undefined,
  roomId: string,
  ready: boolean,
  reveal: (id: string, focus: boolean, finish: () => void) => () => void
) {
  const key = group && sourceKey(group, roomId, folderWorkspaceKey(group.folderWorkspaceId))
  const [source, setSource] = useNativeChatViewState<GroupRoomSource | null>(key, null, 1)
  useEffect(() => {
    if (!source || !ready) {
      return
    }
    return reveal(source.messageId, true, () => {
      setSource((current) => (current === source ? null : current))
    })
  }, [ready, source, setSource, reveal])
  return setSource
}

export function revealOpenGroupSource(group: BotGroup, roomId: string, source: GroupRoomSource) {
  const state = useAppStore.getState()
  const tab = roomTab(state, group, roomId)
  if (
    tab &&
    tab === selectFrontTab(state) &&
    (!source.tabId || source.tabId === tab.id || !state.getTab(source.tabId)) &&
    (!tab.executionHostId || tab.executionHostId === group.hostId) &&
    !roomTabIsElsewhere(group, tab.id)
  ) {
    rememberGroupSource({ tabId: tab.id, worktreeId: tab.worktreeId }, group, roomId, source)
  }
}

export async function openGroupArtifactSource(
  group: BotGroup,
  { roomId, messageId }: GroupArtifact
) {
  try {
    const source = { messageId }
    if (await openBotGroup(group, roomId, source)) {
      revealOpenGroupSource(group, roomId, source)
    }
  } catch (error) {
    toast.error(botErrorMessage(error))
  }
}
