import React, { useEffect, useMemo, useState } from 'react'
import { shownRowCount } from '#shared/list-overflow'
import { CHAT_TREE_CAPS } from '#shared/bots/chat-tree/bot-chat-tree'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { useWindowStreamVisible } from '@/lib/window-activity/use-window-stream-visibility'
import type { BotChatTree } from '../../chat-tree/use-bot-chat-tree'

// Keep paging independent of mounting and folding. Automatically fetch at most
// one extra page per chat. Older history stays reachable from either end of a handoff.
export function useTaskPages(tree: BotChatTree) {
  const { chats, loadMore, workerDetailsUnavailable, retry } = tree
  const visible = useWindowStreamVisible(0)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(new Map<string, string>())
  const busy = React.useRef(false)
  const blocked = workerDetailsUnavailable || tree.refreshFailed || tree.state !== 'ready'
  useEffect(() => {
    if (blocked) {
      setFailed((previous) => (previous.size ? new Map() : previous))
    }
  }, [blocked])
  const next = React.useCallback(
    (id: string, cursor: string) => {
      if (busy.current) {
        return
      }
      busy.current = true
      setLoading(true)
      loadMore(id, (ok) => {
        busy.current = false
        setLoading(false)
        setFailed((old) => {
          const updated = new Map(old)
          if (ok) {
            updated.delete(id)
          } else {
            updated.set(id, cursor)
          }
          return updated
        })
      })
    },
    [loadMore]
  )
  const pages = useMemo(() => {
    const home = chats.find((c) => c.origin === 'home' && !c.closed)
    return chats.flatMap((c) => {
      const room = home && isBotGroupMemberSession(c.chatId)
      if ((c.closed && !room) || c.finished.length >= c.finishedTotal) {
        return []
      }
      const cursor = JSON.stringify([
        c.finishedTotal,
        c.finished.slice(0, CHAT_TREE_CAPS.finishedShown).map((w) => [w.key, w.settledAt]),
        c.finished.at(-1)?.key,
        c.finished.length
      ])
      return [
        {
          id: c.chatId,
          owner: room ? home.chatId : c.chatId,
          cursor,
          failed: failed.get(c.chatId) === cursor,
          count: shownRowCount(c.finishedTotal - c.finished.length, CHAT_TREE_CAPS.step),
          first: c.finished.length <= CHAT_TREE_CAPS.finishedShown
        }
      ]
    })
  }, [chats, failed])
  const pending = pages.find((p) => p.first && !p.failed)
  const id = pending?.id
  const cursor = pending?.cursor
  const advance = React.useEffectEvent(next)
  useEffect(() => {
    if (!visible || blocked || loading || id === undefined || cursor === undefined) {
      return
    }
    const timer = window.setTimeout(() => advance(id, cursor), 1000)
    return () => window.clearTimeout(timer)
  }, [id, cursor, loading, blocked, visible])
  return useMemo(
    () => (owner: string) => {
      const page =
        pages.find((p) => p.owner === owner && p.failed) ?? pages.find((p) => p.owner === owner)
      if (!page) {
        return undefined
      }
      return {
        count: page.count,
        loading,
        failed: !!blocked || page.failed,
        next: blocked ? retry : () => next(page.id, page.cursor)
      }
    },
    [loading, pages, next, blocked, retry]
  )
}
