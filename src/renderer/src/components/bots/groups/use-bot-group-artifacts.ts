import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupRoomTimeline } from '#shared/bots/groups/bot-group-room-order'
import {
  readBotGroupTranscript,
  type BotGroupTranscript
} from '#shared/bots/groups/bot-group-transcript'
import {
  useNativeChatViewState,
  writeNativeChatViewMemory
} from '@/components/native-chat/pane/ownership/native-chat-view-memory'
import { openBotGroup, roomTab, roomTabIsElsewhere } from '@/lib/bot-group-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { botErrorMessage } from '../core/bot-presentation'
import { groupRoomArtifacts, type GroupArtifact } from './bot-group-artifacts'

const SOURCE_KEY = 'bot-group-artifact-source'
type Page = { roomId: string; before?: number }
const PAGES_PER_BATCH = 3

/** Read the other rooms' recent replies while open. Older pages are opt-in, newest page of each room first. */
export function useGroupArtifactHistory(group: BotGroup, roomId: string, before?: number) {
  const { hostId, id: groupId } = group
  const [queue, setQueue] = useState<Page[]>(() => {
    const others = [group.id, ...(group.threads ?? []).map((thread) => thread.id)].filter(
      (id) => id !== roomId
    )
    return [...others.map((id) => ({ roomId: id })), ...(before ? [{ roomId, before }] : [])]
  })
  const [remaining, setRemaining] = useState(() =>
    Math.min(PAGES_PER_BATCH, queue.filter((page) => !page.before).length)
  )
  const [files, setFiles] = useState<GroupArtifact[]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const next = queue[0]
    if (!next || !remaining) {
      return
    }
    const threadId = next.roomId === groupId ? undefined : next.roomId
    const controller = new AbortController()
    const { signal } = controller
    void readBotGroupTranscript(
      (query) =>
        callBotRpc<BotGroupTranscript>(
          { hostId },
          'bots.groups.read',
          { groupId, threadId, ...query },
          { signal, abortableLocal: true }
        ),
      null,
      next.before,
      () => !signal.aborted
    )
      .then((page) => {
        if (signal.aborted) {
          return
        }
        const rows = botGroupRoomTimeline(page.messages, page.replies, page.hasEarlier)
        const found = groupRoomArtifacts(groupId, next.roomId, rows)
        const more = queue.slice(1)
        const earlier = page.messages[0]?.sequence
        if (page.hasEarlier && earlier && (next.before === undefined || earlier < next.before)) {
          more.push({ roomId: next.roomId, before: earlier })
        }
        setQueue(more)
        setFiles((prev) => prev.concat(found))
        setRemaining(remaining - 1)
      })
      .catch((reason: unknown) => {
        if (!signal.aborted) {
          setError(botErrorMessage(reason))
          setRemaining(0)
        }
      })
    return () => controller.abort()
  }, [groupId, hostId, queue, remaining])
  return {
    files,
    error,
    loading: remaining > 0,
    hasMore: queue.length > 0,
    loadMore() {
      setError(null)
      setRemaining(Math.min(PAGES_PER_BATCH, queue.length))
    }
  }
}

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

export async function openGroupArtifactSource(
  group: BotGroup,
  { roomId, messageId }: GroupArtifact
) {
  try {
    if (!(await openBotGroup(group, roomId))) {
      return
    }
    const state = useAppStore.getState()
    const tab = roomTab(state, group, roomId)
    if (tab && tab === selectFrontTab(state) && !roomTabIsElsewhere(group, tab.id)) {
      writeNativeChatViewMemory(
        { tabId: tab.id, worktreeId: tab.worktreeId },
        SOURCE_KEY,
        messageId
      )
    }
  } catch (error) {
    toast.error(botErrorMessage(error))
  }
}
