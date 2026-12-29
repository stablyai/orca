import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { botGroupRoomConcerned } from '#shared/bots/core/bot-change-scope'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { callBotRpc } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { createGroupArtifactHistory, type GroupArtifactHistory } from './bot-group-artifact-history'

/** Read the other rooms' recent replies while open. Older pages are opt-in, newest page of each room first. */
export function useGroupArtifactHistory(
  group: BotGroup,
  roomId: string,
  open: boolean,
  before?: number
) {
  const { hostId, id: groupId } = group
  const [history, setHistory] = useState<GroupArtifactHistory>({
    files: [],
    error: null,
    loading: true,
    hasMore: false
  })
  const reader = useRef<ReturnType<typeof createGroupArtifactHistory> | null>(null)
  const preview = useRef<AbortController | null>(null)
  const createReader = useEffectEvent((signal: AbortSignal) => {
    const next = createGroupArtifactHistory(group, roomId, before, signal, setHistory)
    next.addRooms(group, true)
    return next
  })
  useEffect(() => {
    if (!open) {
      return
    }
    const controller = new AbortController()
    const next = createReader(controller.signal)
    reader.current = next
    const stop = onBotsChanged(
      (_host, scope) => {
        if (botGroupRoomConcerned(scope, groupId)) {
          next.refresh()
        }
      },
      hostId,
      { kinds: ['groups'] }
    )
    return () => {
      stop()
      controller.abort()
      preview.current?.abort()
      reader.current = null
    }
  }, [groupId, hostId, roomId, open])
  useEffect(() => reader.current?.addRooms(group), [group])
  return {
    ...history,
    // Removing a member revokes its turns and bumps the revision in the same transaction.
    async previewFile(show: () => void, reveal: () => void) {
      preview.current?.abort()
      const controller = new AbortController()
      preview.current = controller
      const { signal } = controller
      const current = await callBotRpc<{ groups: BotGroup[] }>(
        { hostId },
        'bots.groups.list',
        {},
        { signal, abortableLocal: true }
      ).then(
        ({ groups }) =>
          groups.some((entry) => entry.id === groupId && entry.revision === group.revision),
        () => false
      )
      if (!signal.aborted) {
        if (current) {
          show()
        } else {
          reveal()
        }
      }
    },
    loadMore() {
      reader.current?.loadMore()
    }
  }
}
