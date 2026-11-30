// Per-bot primitive owner-name selector for desktop item-answer cards and settled item notes.
import { useCallback, useContext, useSyncExternalStore } from 'react'
import type { Bot } from '../../../shared/bot-types'
import { resolveBotItemOwnerName, type BotItemOwner } from '../../../shared/bots/bot-item-owner'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { NativeChatVisualOwnerContext } from '@/components/native-chat/media/visuals/native-chat-visual-owner'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { ownBotHost } from './bot-hosts'
import { readHostBots, subscribeToBots } from './bot-catalog'

const hostBotNamesByList = new WeakMap<readonly Bot[], Map<string, string>>()

type WatchedBotEntry = {
  hostId: ExecutionHostId
  botId: string
  lastName: string | undefined
  listeners: Set<() => void>
}

const watchedBots = new Map<string, WatchedBotEntry>()
let unsubscribeCatalog: (() => void) | null = null

function hostBotName(hostId: ExecutionHostId, botId: string): string | undefined {
  const list = readHostBots(hostId)
  let index = hostBotNamesByList.get(list)
  if (!index) {
    index = new Map(list.map((entry) => [entry.id, entry.name]))
    hostBotNamesByList.set(list, index)
  }
  return index.get(botId)
}

function handleBotCatalogChange(): void {
  for (const entry of watchedBots.values()) {
    const nextName = hostBotName(entry.hostId, entry.botId)
    if (nextName === entry.lastName) {
      continue
    }
    entry.lastName = nextName
    for (const listener of entry.listeners) {
      listener()
    }
  }
}

function subscribeToHostBotName(
  hostId: ExecutionHostId,
  botId: string,
  listener: () => void
): () => void {
  const key = `${hostId}\0${botId}`
  let entry = watchedBots.get(key)
  if (!entry) {
    entry = {
      hostId,
      botId,
      lastName: hostBotName(hostId, botId),
      listeners: new Set()
    }
    watchedBots.set(key, entry)
  }
  entry.listeners.add(listener)
  if (!unsubscribeCatalog) {
    unsubscribeCatalog = subscribeToBots(handleBotCatalogChange)
  }
  return () => {
    const current = watchedBots.get(key)
    if (!current) {
      return
    }
    current.listeners.delete(listener)
    if (current.listeners.size === 0) {
      watchedBots.delete(key)
    }
    if (watchedBots.size === 0 && unsubscribeCatalog) {
      unsubscribeCatalog()
      unsubscribeCatalog = null
    }
  }
}

/**
 * The current display name of an item's owning bot on the chat's host, falling back to the saved
 * snapshot name when the catalog does not hold that bot. Multiplexes one catalog subscription by
 * (hostId, botId) so unrelated Needs You count changes wake zero mounted rows.
 */
export function useBotItemOwnerName(
  owner: BotItemOwner | null | undefined,
  target?: RuntimeClientTarget
): string | null {
  const contextTarget = useContext(NativeChatVisualOwnerContext)?.target
  const resolvedTarget = target ?? contextTarget
  const hostId = resolvedTarget ? getRuntimeTargetHostId(resolvedTarget) : ownBotHost().hostId
  const botId = owner?.botId ?? null
  const subscribe = useCallback(
    (listener: () => void) => (botId ? subscribeToHostBotName(hostId, botId, listener) : () => {}),
    [hostId, botId]
  )
  const read = (): string | null =>
    owner ? resolveBotItemOwnerName(owner, hostBotName(hostId, owner.botId)) : null
  return useSyncExternalStore(subscribe, read, read)
}
