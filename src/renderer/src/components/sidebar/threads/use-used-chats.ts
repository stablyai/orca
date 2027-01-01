import { useEffect, useMemo, useReducer } from 'react'
import { useShallow } from '@/store/shallow'
import {
  markOrcaOpenedChatUsed,
  useUsedOrcaOpenedChats
} from '@/store/native-chat/orca-opened-chats'
import {
  getStructuredAgentSessionStatusFeed,
  type StructuredAgentSessionStatusFeedOwner
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { SavedThread } from './thread-record'

const sameChats = (chats: ReadonlyMap<string, SavedThread['host']>) => chats
const sameIds = (ids: ReadonlySet<string>) => ids
const sameFeeds = (feeds: ReadonlySet<StructuredAgentSessionStatusFeedOwner>) => feeds

type ChatFeed = { chat: string; feed: StructuredAgentSessionStatusFeedOwner }

function reportsUse(feed: StructuredAgentSessionStatusFeedOwner, chat: string): boolean {
  return !!(
    feed.getSnapshot().get(chat)?.status || feed.getNamingSnapshot().get(chat)?.conversationName
  )
}

/** False while its host is out of reach: another device may have used the chat since. */
function confirmsUnused(feed: StructuredAgentSessionStatusFeedOwner, chat: string): boolean {
  return (
    feed.getNamingActive(chat) !== null &&
    feed.getNamingSnapshot().get(chat)?.unused === true &&
    !reportsUse(feed, chat)
  )
}

/** The feeds change in place; `_revision` says when to read them again. */
function readUnusedChats(feeds: readonly ChatFeed[], _revision: number): ReadonlySet<string> {
  return new Set(feeds.flatMap(({ chat, feed }) => (confirmsUnused(feed, chat) ? [chat] : [])))
}

/** Which chats Orca opened are known to be used or unused. A chat in neither set is unknown. */
export function useUsedChats(rows: ReadonlyMap<string, SavedThread>): {
  used: ReadonlySet<string>
  unused: ReadonlySet<string>
} {
  const marked = useShallow(sameChats)(
    useMemo(() => {
      const chats = new Map<string, SavedThread['host']>()
      for (const row of rows.values()) {
        if (row.unused && row.chat && !row.deleted && row.completionAt === undefined) {
          chats.set(row.chat, row.host)
        }
      }
      return chats
    }, [rows])
  )
  const feeds = useMemo(
    () =>
      [...marked].flatMap(([chat, host]) => {
        const target = structuredAgentSessionTargetForHost(host)
        return target ? [{ chat, feed: getStructuredAgentSessionStatusFeed(target) }] : []
      }),
    [marked]
  )
  const activeFeeds = useShallow(sameFeeds)(
    useMemo(() => new Set(feeds.map(({ feed }) => feed)), [feeds])
  )
  const [revision, refresh] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    const stops = feeds.map(({ chat, feed }) => {
      const check = () => {
        if (reportsUse(feed, chat)) {
          markOrcaOpenedChatUsed(chat)
        }
        refresh()
      }
      check()
      return feed.subscribeSession(chat, check)
    })
    return () => stops.forEach((stop) => stop())
  }, [feeds])
  // Apart from the rows: releasing a feed's last hold restarts its stream and shows every hidden row.
  useEffect(() => {
    const stops = [...activeFeeds].map((feed) => feed.activate())
    return () => stops.forEach((stop) => stop())
  }, [activeFeeds])
  const unused = useMemo(() => readUnusedChats(feeds, revision), [feeds, revision])
  return { used: useUsedOrcaOpenedChats(marked), unused: useShallow(sameIds)(unused) }
}
