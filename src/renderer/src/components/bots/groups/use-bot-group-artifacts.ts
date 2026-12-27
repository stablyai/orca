import { useEffect, useRef, useState } from 'react'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupRoomTimeline } from '#shared/bots/groups/bot-group-room-order'
import {
  readBotGroupTranscript,
  type BotGroupTranscript
} from '#shared/bots/groups/bot-group-transcript'
import { callBotRpc } from '@/lib/bot-hosts'
import { botErrorMessage } from '../core/bot-presentation'
import { groupRoomArtifacts, type GroupArtifact } from './bot-group-artifacts'

type Page = { roomId: string; before?: number }
const PAGES_PER_BATCH = 3

/** Read the other rooms' recent replies while open. Older pages are opt-in, newest page of each room first. */
export function useGroupArtifactHistory(
  group: BotGroup,
  roomId: string,
  open: boolean,
  before?: number
) {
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
  const preview = useRef<AbortController | null>(null)
  useEffect(() => () => preview.current?.abort(), [open])
  useEffect(() => {
    const next = queue[0]
    if (!open || !next || !remaining) {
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
        if (page.group.revision !== group.revision) {
          for (const file of found) {
            file.href = undefined
          }
        }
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
  }, [groupId, group.revision, hostId, queue, remaining, open])
  return {
    files,
    error,
    loading: remaining > 0,
    hasMore: queue.length > 0,
    // Removing a member revokes its turns and bumps the revision in the same transaction.
    async previewFile(file: GroupArtifact, show: () => void, reveal: () => void) {
      preview.current?.abort()
      if (!files.includes(file)) {
        show()
        return
      }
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
      setError(null)
      setRemaining(Math.min(PAGES_PER_BATCH, queue.length))
    }
  }
}
