import { useEffect, useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import {
  markOrcaOpenedChatUsed,
  useUsedOrcaOpenedChats
} from '@/store/native-chat/orca-opened-chats'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { SavedThread } from './thread-record'

const sameChats = (chats: ReadonlyMap<string, SavedThread['host']>) => chats

/** The used chats among those Orca opened, also when another device wrote in one after its tab closed here. */
export function useUsedChats(rows: ReadonlyMap<string, SavedThread>): ReadonlySet<string> {
  const unused = useShallow(sameChats)(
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
  useEffect(() => {
    const stops = [...unused].flatMap(([chat, host]) => {
      const target = structuredAgentSessionTargetForHost(host)
      if (!target) {
        return []
      }
      const feed = getStructuredAgentSessionStatusFeed(target)
      // A chat has no status until its host has saved a message. A window that opens later hears
      // only the name of a closed chat, which comes from its first message or a rename.
      const check = () => {
        if (
          feed.getSnapshot().get(chat)?.status ||
          feed.getNamingSnapshot().get(chat)?.conversationName
        ) {
          markOrcaOpenedChatUsed(chat)
        }
      }
      check()
      return [feed.subscribeSession(chat, check), feed.activate()]
    })
    return () => stops.forEach((stop) => stop())
  }, [unused])
  return useUsedOrcaOpenedChats()
}
