import { useSyncExternalStore } from 'react'
import type { BotGroup } from '../../../../src/shared/bots/bot-group-schema'
import { getBotSidebarListRows } from '../../../../src/shared/bots/bot-sidebar-group-rows'
import { botGroupFoldRows, type BotGroupFoldChild } from '../../bots/bot-group-fold-rows'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'

type FoldableRow = { key: string } & (
  | { kind: 'shared' }
  | ({ pairedHostId: string; executionHost: ExecutionHostId } & (
      | { kind: 'bot'; bot: { id: string }; needsYou: number }
      | {
          kind: 'group'
          group: Pick<BotGroup, 'members' | 'remoteMembers' | 'threads'>
          itemsNeedingYou?: number
        }
    ))
)

/** A Home row and, for a group with members listed, its fold and the members shown under it. */
export type HomeBotBlock<R> = {
  row: R
  fold?: { open: boolean; count: number; needsYou: number }
  children?: readonly BotGroupFoldChild[]
  members: readonly R[]
}

const botAt = (pairedHostId: string, executionHost: string, botId: string) =>
  `${pairedHostId}\n${executionHost}\n${botId}`

/**
 * Home's rows with each group's member bots folded under it, as the computer's Bots list folds them.
 * Home keeps its own order, needs you then recent: a group takes the place of its first-ranked member.
 */
export function foldHomeBotRows<R extends FoldableRow>(
  rows: readonly R[],
  openGroupKey: string | null,
  closedThreads?: ReadonlySet<string>
): HomeBotBlock<R>[] {
  const keyOf = new Map<string, string>()
  for (const row of rows) {
    if (row.kind === 'bot') {
      keyOf.set(botAt(row.pairedHostId, row.executionHost, row.bot.id), row.key)
    }
  }
  const memberKeys = (row: R): string[] =>
    row.kind !== 'group'
      ? []
      : [
          ...row.group.members.map(({ botId }) =>
            botAt(row.pairedHostId, row.executionHost, botId)
          ),
          ...(row.group.remoteMembers ?? []).map(({ environmentId, botId }) =>
            botAt(row.pairedHostId, toRuntimeExecutionHostId(environmentId), botId)
          )
        ].flatMap((at) => keyOf.get(at) ?? [])
  const rank = new Map(rows.map((row, at) => [row.key, at]))
  const listed = getBotSidebarListRows(
    rows.map((row) =>
      row.kind === 'group'
        ? { kind: 'group' as const, id: row.key, group: row, home: null }
        : { kind: 'bot' as const, id: row.key, bot: row, home: null }
    ),
    memberKeys,
    openGroupKey
  )
  const blocks = listed.map((entry): HomeBotBlock<R> & { at: number } => {
    if (entry.kind === 'bot' || entry.group.kind !== 'group') {
      const row = entry.kind === 'bot' ? entry.bot : entry.group
      return { row, members: [], at: rank.get(entry.id) ?? 0 }
    }
    const members = entry.members.map((member) => member.bot)
    const open = entry.id === openGroupKey
    return {
      row: entry.group,
      fold: {
        open,
        count: members.length,
        needsYou: members.reduce(
          (sum, member) => sum + (member.kind === 'bot' ? member.needsYou : 0),
          0
        )
      },
      children: open
        ? botGroupFoldRows(entry.group.group, closedThreads, entry.group.itemsNeedingYou)
        : [],
      members: open ? members : [],
      at: entry.members.reduce(
        (first, member) => Math.min(first, rank.get(member.id) ?? 0),
        rank.get(entry.id) ?? 0
      )
    }
  })
  return blocks.sort((a, b) => a.at - b.at).map(({ at: _at, ...block }) => block)
}

// Home's one open group, by row key: Home spans computers, so it keeps its own while the app runs.
let openKey: string | null = null
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Opens a group on Home, folding the one open before; opening the open one folds it. */
export function toggleHomeBotGroup(groupKey: string): void {
  openKey = openKey === groupKey ? null : groupKey
  listeners.forEach((listener) => listener())
}

export function useHomeBotOpenGroup(): string | null {
  return useSyncExternalStore(subscribe, () => openKey)
}
