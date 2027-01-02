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
  // 每个打开的聊天只自动续读一次，空值表示已尝试且没有待重试的游标。
  const [attempts, setAttempts] = useState(new Map<string, string | null>())
  const busy = React.useRef(false)
  const blocked = workerDetailsUnavailable || tree.refreshFailed || tree.state !== 'ready'
  useEffect(() => {
    setAttempts((old) => {
      if (!old.size) {
        return old
      }
      const hasHome = chats.some((c) => c.origin === 'home' && !c.closed)
      const open = new Set(
        chats
          .filter((c) => !c.closed || (hasHome && isBotGroupMemberSession(c.chatId)))
          .map((c) => c.chatId)
      )
      let updated: Map<string, string | null> | undefined
      for (const [id, failure] of old) {
        if (!blocked && !open.has(id)) {
          if (!updated) {
            updated = new Map(old)
          }
          updated.delete(id)
        } else if (blocked && failure) {
          if (!updated) {
            updated = new Map(old)
          }
          updated.set(id, null)
        }
      }
      return updated ?? old
    })
  }, [chats, blocked])
  const next = React.useCallback(
    (id: string, cursor: string) => {
      if (busy.current) {
        return
      }
      busy.current = true
      setLoading(true)
      setAttempts((old) => new Map(old).set(id, null))
      loadMore(id, (ok) => {
        busy.current = false
        setLoading(false)
        if (!ok) {
          setAttempts((old) => (old.has(id) ? new Map(old).set(id, cursor) : old))
        }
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
          failed: attempts.get(c.chatId) === cursor,
          count: shownRowCount(c.finishedTotal - c.finished.length, CHAT_TREE_CAPS.step),
          first: !attempts.has(c.chatId) && c.finished.length <= CHAT_TREE_CAPS.finishedShown
        }
      ]
    })
  }, [chats, attempts])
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
