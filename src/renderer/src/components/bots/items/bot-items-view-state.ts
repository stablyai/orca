import type { BotRef } from '@/lib/bot-hosts'
import { botHostKey } from '../../../../../shared/bots/bot-host-key'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { BotItemsViewMode } from './use-bot-items-view-mode'

export function groupCatalogReady(
  group: {
    hostId: ExecutionHostId
    members: readonly { botId: string }[]
    remoteMembers?: readonly { environmentId: string; botId: string }[]
  },
  members: readonly BotRef[],
  hostSettled: (host: ExecutionHostId) => boolean
): boolean {
  const remote = group.remoteMembers ?? []
  if (members.length === group.members.length + remote.length) {
    return true
  }
  const matched = new Set(members.map((bot) => botHostKey(bot.hostId, bot.id)))
  const resolved = (host: ExecutionHostId, id: string): boolean =>
    matched.has(botHostKey(host, id)) || hostSettled(host)
  return (
    group.members.every((m) => resolved(group.hostId, m.botId)) &&
    remote.every((m) => resolved(toRuntimeExecutionHostId(m.environmentId), m.botId))
  )
}

export function boardColumnRowCount(
  total: number,
  asks: { needs: readonly unknown[]; stoppedForSignIn: readonly unknown[] } | null | undefined
): number {
  return total + (asks ? asks.needs.length + asks.stoppedForSignIn.length : 0)
}

export function showBotItemsToolbar({
  mode,
  ready,
  catalogReady = true,
  searching = false,
  rows,
  filtered
}: {
  mode: BotItemsViewMode
  ready: boolean
  catalogReady?: boolean
  searching?: boolean
  rows: boolean
  filtered: boolean
}): boolean {
  return catalogReady && ready && !searching && (mode === 'board' || rows || filtered)
}
