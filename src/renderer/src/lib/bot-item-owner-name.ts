// Per-bot primitive owner-name selector for desktop item-answer cards and settled item notes.
import { useContext, useSyncExternalStore } from 'react'
import type { Bot } from '../../../shared/bot-types'
import { resolveBotItemOwnerName, type BotItemOwner } from '../../../shared/bots/bot-item-owner'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { NativeChatVisualOwnerContext } from '@/components/native-chat/media/visuals/native-chat-visual-owner'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { ownBotHost } from './bot-hosts'
import { readHostBots, subscribeToBotChanges } from './bot-catalog'

const subscribeToNothing = (): (() => void) => () => {}
const hostBotNamesByList = new WeakMap<readonly Bot[], Map<string, string>>()

function hostBotName(hostId: ExecutionHostId, botId: string): string | undefined {
  const list = readHostBots(hostId)
  let index = hostBotNamesByList.get(list)
  if (!index) {
    index = new Map(list.map((entry) => [entry.id, entry.name]))
    hostBotNamesByList.set(list, index)
  }
  return index.get(botId)
}

/**
 * The current display name of an item's owning bot on the chat's host, falling back to the saved
 * snapshot name when the catalog does not hold that bot. Selects only that bot's primitive name so
 * unrelated bot-catalog changes never re-render the row.
 */
export function useBotItemOwnerName(
  owner: BotItemOwner | null | undefined,
  target?: RuntimeClientTarget
): string | null {
  const contextTarget = useContext(NativeChatVisualOwnerContext)?.target
  const resolvedTarget = target ?? contextTarget
  const hostId = resolvedTarget ? getRuntimeTargetHostId(resolvedTarget) : ownBotHost().hostId
  const read = (): string | null =>
    owner ? resolveBotItemOwnerName(owner, hostBotName(hostId, owner.botId)) : null
  return useSyncExternalStore(owner ? subscribeToBotChanges : subscribeToNothing, read, read)
}
