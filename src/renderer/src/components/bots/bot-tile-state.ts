import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'
import { loadBotTileState, saveBotTileState } from './bot-tile-storage'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { useSyncExternalStore } from 'react'
import { appStoreActions } from '@/store/actions'
import {
  botTileLeaves,
  canSplitBotTile,
  removeBotTile,
  setBotTileRatio,
  splitBotTile,
  validateBotTileState,
  type BotTilePath,
  type BotTileWindowState
} from '../../../../shared/bots/bot-tile-layout'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../shared/bot-types'
import type { TabGroupSplitDirection } from '../../../../shared/workspace-layout/tab-groups/tab-types'

let state: BotTileWindowState = { root: null, focusedPaneId: null }
const listeners = new Set<() => void>()
const sizes = new Map<string, { width: number; height: number }>()
let restored = false
let workspaceSize = { width: 0, height: 0 }
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const snapshot = (): BotTileWindowState => state
function publish(next: BotTileWindowState): void {
  if (next !== state) {
    state = next
    if (restored && typeof localStorage !== 'undefined') {
      saveBotTileState(localStorage, currentWindowKey(), state)
    }
    listeners.forEach((listener) => listener())
  }
}
export function useBotTileState(): BotTileWindowState {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
export function setBotTileSize(paneId: string | null, width: number, height: number): void {
  if (paneId) {
    sizes.set(paneId, { width, height })
  } else {
    workspaceSize = { width, height }
  }
}
export function botTileCanSplit(paneId: string | null, direction: TabGroupSplitDirection): boolean {
  const size = paneId ? sizes.get(paneId) : workspaceSize
  return Boolean(size && canSplitBotTile(size.width, size.height, direction, 1))
}
export function focusBotTile(paneId: string): void {
  if (
    state.focusedPaneId !== paneId &&
    botTileLeaves(state.root).some((leaf) => leaf.paneId === paneId)
  ) {
    publish({ ...state, focusedPaneId: paneId })
  }
}
export function openBotTile(current: Bot, bot: Bot, direction: TabGroupSplitDirection): void {
  const leaves = botTileLeaves(state.root)
  const currentLeaf =
    leaves.length > 1
      ? leaves.find((leaf) => leaf.hostId === current.hostId && leaf.botId === current.id)
      : undefined
  const existing = leaves.find((leaf) => leaf.hostId === bot.hostId && leaf.botId === bot.id)
  if (currentLeaf && existing) {
    if (appStoreActions.setActiveWorktree(folderWorkspaceKey(bot.folderWorkspaceId), bot.hostId)) {
      focusBotTile(existing.paneId)
    }
    return
  }
  const paneId = currentLeaf?.paneId ?? createNonSecureContextUuid()
  const initial: BotTileWindowState = currentLeaf
    ? state
    : {
        root: { type: 'leaf', paneId, botId: current.id, hostId: current.hostId },
        focusedPaneId: paneId
      }
  if (!botTileCanSplit(currentLeaf ? paneId : null, direction)) {
    return
  }
  const next = splitBotTile(
    initial,
    paneId,
    { type: 'leaf', paneId: createNonSecureContextUuid(), botId: bot.id, hostId: bot.hostId },
    direction
  )
  if (appStoreActions.setActiveWorktree(folderWorkspaceKey(bot.folderWorkspaceId), bot.hostId)) {
    publish(next)
  }
}
export function closeBotTile(paneId: string, bots: readonly Bot[]): void {
  const next = removeBotTile(state, paneId)
  const leaf = botTileLeaves(next.root).find((item) => item.paneId === next.focusedPaneId)
  const bot = bots.find((item) => item.id === leaf?.botId && item.hostId === leaf.hostId)
  if (
    bot &&
    !appStoreActions.setActiveWorktree(folderWorkspaceKey(bot.folderWorkspaceId), bot.hostId)
  ) {
    return
  }
  publish(next)
}
export function resizeBotTile(path: BotTilePath, ratio: number): void {
  if (state.root) {
    publish({ ...state, root: setBotTileRatio(state.root, path, ratio) })
  }
}

export function restoreBotTiles(): void {
  if (restored) {
    return
  }
  const saved =
    typeof localStorage === 'undefined' ? null : loadBotTileState(localStorage, currentWindowKey())
  restored = true
  if (!state.root && saved) {
    publish(saved)
  } else if (state.root && typeof localStorage !== 'undefined') {
    saveBotTileState(localStorage, currentWindowKey(), state)
  }
}

export function reconcileBotTiles(
  hasBot: (hostId: ExecutionHostId, botId: string) => boolean
): void {
  if (!restored) {
    return
  }
  const next = validateBotTileState(state, hasBot)
  if (JSON.stringify(state) !== JSON.stringify(next)) {
    publish(next)
  }
}
