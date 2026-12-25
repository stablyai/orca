// Per-bot primitive owner-name selector for desktop item-answer cards and settled item notes.
import { useCallback, useContext, useSyncExternalStore } from 'react'
import type { Bot } from '../../../shared/bot-types'
import {
  resolveBotItemOwnerName,
  type BotItemOwner
} from '../../../shared/bots/items/bot-item-owner'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { NativeChatVisualOwnerContext } from '@/components/native-chat/media/visuals/native-chat-visual-owner'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { ownBotHost } from './bot-hosts'
import { readHostBots, subscribeToBotChanges } from './bot-catalog'

const hostBotNamesByList = new WeakMap<readonly Bot[], Map<string, string>>()

type WatchedBotEntry = {
  lastName: string | undefined
  listeners: Set<() => void>
}

type WatchedHostEntry = {
  lastList: readonly Bot[] | undefined
  bots: Map<string, WatchedBotEntry>
}

const watchedHosts = new Map<ExecutionHostId, WatchedHostEntry>()
let unsubscribeCatalog: (() => void) | null = null

function botNamesForList(list: readonly Bot[]): Map<string, string> {
  let index = hostBotNamesByList.get(list)
  if (!index) {
    index = new Map(list.map((entry) => [entry.id, entry.name]))
    hostBotNamesByList.set(list, index)
  }
  return index
}

function hostBotName(hostId: ExecutionHostId, botId: string): string | undefined {
  return botNamesForList(readHostBots(hostId)).get(botId)
}

function handleBotCatalogChange(): void {
  for (const [hostId, hostEntry] of watchedHosts) {
    const list = readHostBots(hostId)
    if (list === hostEntry.lastList) {
      continue
    }
    hostEntry.lastList = list
    const names = botNamesForList(list)
    for (const [botId, botEntry] of hostEntry.bots) {
      const nextName = names.get(botId)
      if (nextName === botEntry.lastName) {
        continue
      }
      botEntry.lastName = nextName
      for (const listener of botEntry.listeners) {
        listener()
      }
    }
  }
}

function subscribeToHostBotName(
  hostId: ExecutionHostId,
  botId: string,
  listener: () => void
): () => void {
  let hostEntry = watchedHosts.get(hostId)
  if (!hostEntry) {
    hostEntry = { lastList: readHostBots(hostId), bots: new Map() }
    watchedHosts.set(hostId, hostEntry)
  }
  let botEntry = hostEntry.bots.get(botId)
  if (!botEntry) {
    botEntry = { lastName: hostBotName(hostId, botId), listeners: new Set() }
    hostEntry.bots.set(botId, botEntry)
  }
  botEntry.listeners.add(listener)
  if (!unsubscribeCatalog) {
    unsubscribeCatalog = subscribeToBotChanges(handleBotCatalogChange)
  }
  return () => {
    const currentHost = watchedHosts.get(hostId)
    const currentBot = currentHost?.bots.get(botId)
    if (!currentHost || !currentBot) {
      return
    }
    currentBot.listeners.delete(listener)
    if (currentBot.listeners.size === 0) {
      currentHost.bots.delete(botId)
    }
    if (currentHost.bots.size === 0) {
      watchedHosts.delete(hostId)
    }
    if (watchedHosts.size === 0 && unsubscribeCatalog) {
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
