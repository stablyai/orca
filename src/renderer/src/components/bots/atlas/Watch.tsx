import { useEffect, useRef, useState } from 'react'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotHostOffline } from '@/lib/bot-host-views'
import type { Bot } from '../../../../../shared/bot-types'
import { useBotOwnChatTree } from '../use-bot-chat-tree'
import { observe, storageKey, type History, type Notice } from './model'
export function read(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
export function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}
function baseline(key: string) {
  try {
    const data: History = JSON.parse(read(key) ?? 'null')
    return Object.values(data).every(Number.isFinite) ? data : null
  } catch {
    return null
  }
}

export type Publish = (key: string, notices: Notice[]) => void

// Keep watching even when a folder or a virtual row is unmounted. The native
// reader shares its cache and coalesces change events with the expanded row.
export function Watch({ bot, id, publish }: { bot: Bot; id: string; publish: Publish }) {
  const offline = useBotHostOffline(bot.hostId)
  const tree = useBotOwnChatTree(offline ? null : bot, false)
  const key = `${storageKey}.${id}`
  const [initial] = useState(() => baseline(key))
  const historyRef = useRef(initial)
  useEffect(() => {
    if (offline) {
      publish(id, [])
      return
    }
    if (tree.state !== 'ready' || !tree.landed || tree.changeUnread || tree.refreshFailed) {
      return
    }
    const previous = historyRef.current
    const { history, notices } = observe(
      tree.chats,
      previous ?? {},
      previous === null,
      sharedBotHostOf(bot.hostId)?.accountId
    )
    if (JSON.stringify(previous) !== JSON.stringify(history)) {
      save(key, JSON.stringify(history))
    }
    historyRef.current = history
    publish(id, notices)
  }, [
    offline,
    bot.hostId,
    tree.chats,
    tree.state,
    tree.landed,
    tree.changeUnread,
    tree.refreshFailed,
    key,
    id,
    publish
  ])
  useEffect(() => () => publish(id, []), [id, publish])
  return null
}
