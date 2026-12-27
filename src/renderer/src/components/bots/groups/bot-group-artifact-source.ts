import { useEffect } from 'react'
import { toast } from 'sonner'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { GroupRoomSource } from '#shared/window-ownership/bot-open-request'
import {
  useNativeChatViewState,
  writeNativeChatViewMemory
} from '@/components/native-chat/pane/ownership/native-chat-view-memory'
import { openBotGroup, roomTab, roomTabIsElsewhere } from '@/lib/bot-group-catalog'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { botErrorMessage } from '../core/bot-presentation'
import type { GroupArtifact } from './bot-group-artifacts'

const SOURCE_KEY = 'bot-group-artifact-source'

export function useGroupArtifactSource(
  ready: boolean,
  reveal: (id: string, focus: boolean) => void
) {
  const [source, setSource] = useNativeChatViewState<string | null>(SOURCE_KEY, null)
  useEffect(() => {
    if (source && ready) {
      setSource(null)
      reveal(source, true)
    }
  }, [ready, source, setSource, reveal])
}

export function revealOpenGroupSource(group: BotGroup, roomId: string, source: GroupRoomSource) {
  const state = useAppStore.getState()
  const tab = roomTab(state, group, roomId)
  if (
    tab &&
    tab === selectFrontTab(state) &&
    (!source.tabId || source.tabId === tab.id) &&
    (!tab.executionHostId || tab.executionHostId === group.hostId) &&
    !roomTabIsElsewhere(group, tab.id)
  ) {
    writeNativeChatViewMemory(
      { tabId: tab.id, worktreeId: tab.worktreeId },
      SOURCE_KEY,
      source.messageId
    )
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
