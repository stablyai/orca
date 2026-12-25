import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useAppStore } from '@/store'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { isBotHomeTab, isHostedBotChatTab } from '../../../../shared/bots/bot-home-tab'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import { loadBotTileState, saveBotTileState } from './bot-tile-storage'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { useSyncExternalStore } from 'react'
import { appStoreActions } from '@/store/actions'
import { onWorkspaceActivation } from '@/lib/workspace/activation/workspace-activation-signal'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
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
const sizeListeners = new Set<() => void>()
const subscribeSizes = (listener: () => void): (() => void) => {
  sizeListeners.add(listener)
  return () => sizeListeners.delete(listener)
}
const sizes = new Map<string, { width: number; height: number }>()
let restored = false
let workspaceSize = { width: 0, height: 0 }
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const snapshot = (): BotTileWindowState => state
function tileStorage(): Storage | undefined {
  try {
    return isPairedWebClientWindow() ? globalThis.sessionStorage : globalThis.localStorage
  } catch {
    return undefined
  }
}

export function selectedTileWorkspaceTab(
  store: Pick<
    ReturnType<typeof useAppStore.getState>,
    'groupsByWorktree' | 'activeGroupIdByWorktree'
  >,
  worktreeId: string
): string | null {
  const groups = store.groupsByWorktree[worktreeId]
  const active =
    groups?.find((group) => group.id === store.activeGroupIdByWorktree[worktreeId]) ?? groups?.[0]
  return active?.activeTabId ?? null
}

export function activateTileHome(bot: Bot): boolean {
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  const snapshot = useAppStore.getState()
  const local = hostlessChatsAreLocal(snapshot, worktreeId)
  const home = snapshot.unifiedTabsByWorktree[worktreeId]?.find(
    (tab) => isHostedBotChatTab(tab, bot, local) && isBotHomeTab(tab, bot)
  )
  if (!home && selectedTileWorkspaceTab(snapshot, worktreeId)) {
    return false
  }
  if (!appStoreActions.setActiveWorktree(worktreeId, bot.hostId)) {
    return false
  }
  if (home) {
    appStoreActions.activateTab(home.id, { worktreeId, recordFocus: false })
  }
  const selected = selectedTileWorkspaceTab(useAppStore.getState(), worktreeId)
  return !selected || selected === home?.id
}

function publish(next: BotTileWindowState): void {
  if (next !== state) {
    state = next
    const storage = restored && tileStorage()
    if (storage) {
      saveBotTileState(storage, currentWindowKey(), state)
    }
    listeners.forEach((listener) => listener())
  }
}
export function useBotTileState(): BotTileWindowState {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
export function setBotTileSize(paneId: string | null, width: number, height: number): void {
  const previous = paneId ? sizes.get(paneId) : workspaceSize
  if (previous?.width === width && previous.height === height) {
    return
  }
  if (paneId) {
    sizes.set(paneId, { width, height })
  } else {
    workspaceSize = { width, height }
  }
  sizeListeners.forEach((listener) => listener())
}
export function botTileCanSplit(paneId: string | null, direction: TabGroupSplitDirection): boolean {
  const size = paneId ? sizes.get(paneId) : workspaceSize
  return Boolean(size && canSplitBotTile(size.width, size.height, direction, 1))
}
export function useBotTileCanSplit(
  paneId: string | null,
  direction: TabGroupSplitDirection
): boolean {
  return useSyncExternalStore(
    subscribeSizes,
    () => botTileCanSplit(paneId, direction),
    () => false
  )
}
export function focusBotTile(paneId: string): void {
  if (
    state.focusedPaneId !== paneId &&
    botTileLeaves(state.root).some((leaf) => leaf.paneId === paneId)
  ) {
    publish({ ...state, focusedPaneId: paneId })
  }
}
onWorkspaceActivation(() => {
  const store = useAppStore.getState()
  const hostId = store.activeWorkspaceExecutionHostId
  const workspaceId = store.activeWorktreeId
  if (!hostId || !workspaceId) {
    return
  }
  const bots = readHostBots(hostId)
  const candidates = botTileLeaves(state.root).filter((leaf) => {
    const bot = bots.find((item) => item.id === leaf.botId && item.hostId === leaf.hostId)
    return (
      bot && leaf.hostId === hostId && folderWorkspaceKey(bot.folderWorkspaceId) === workspaceId
    )
  })
  const selected = selectedTileWorkspaceTab(store, workspaceId)
  const leaf =
    candidates.find((candidate) => {
      const bot = bots.find((item) => item.id === candidate.botId)
      return store.unifiedTabsByWorktree[workspaceId]?.some(
        (tab) => tab.id === selected && isBotHomeTab(tab, bot ?? null)
      )
    }) ?? (candidates.length === 1 ? candidates[0] : undefined)
  if (leaf) {
    focusBotTile(leaf.paneId)
  }
})
export function openBotTile(current: Bot, bot: Bot, direction: TabGroupSplitDirection): void {
  if (getWorkspaceMarkerWindowKey(folderWorkspaceKey(bot.folderWorkspaceId), bot.hostId)) {
    return
  }
  const leaves = botTileLeaves(state.root)
  const existing =
    leaves.length > 1 && leaves.find((leaf) => leaf.hostId === bot.hostId && leaf.botId === bot.id)
  if (existing) {
    if (activateTileHome(bot)) {
      focusBotTile(existing.paneId)
    }
    return
  }
  const currentLeaf =
    leaves.length > 1
      ? (leaves.find((leaf) => leaf.hostId === current.hostId && leaf.botId === current.id) ??
        leaves.find((leaf) => leaf.paneId === state.focusedPaneId) ??
        leaves[0])
      : undefined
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
  if (activateTileHome(bot)) {
    publish(next)
  }
}
export function closeBotTile(paneId: string, bots: readonly Bot[]): void {
  let next = removeBotTile(state, paneId)
  if (next === state) {
    return
  }
  if (state.focusedPaneId === paneId) {
    const leaves = botTileLeaves(next.root)
    const ordered = [
      ...leaves.filter((leaf) => leaf.paneId === next.focusedPaneId),
      ...leaves.filter((leaf) => leaf.paneId !== next.focusedPaneId)
    ]
    const candidates = ordered.flatMap((leaf) => {
      const bot = bots.find((item) => item.id === leaf.botId && item.hostId === leaf.hostId)
      return bot &&
        !getWorkspaceMarkerWindowKey(folderWorkspaceKey(bot.folderWorkspaceId), bot.hostId)
        ? [{ leaf, bot }]
        : []
    })
    const chosen = candidates.find(({ bot }) => activateTileHome(bot)) ?? candidates[0]
    if (chosen) {
      next = { ...next, focusedPaneId: chosen.leaf.paneId }
    }
  }
  sizes.delete(paneId)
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
  const storage = tileStorage()
  const saved = storage ? loadBotTileState(storage, currentWindowKey()) : null
  restored = true
  if (!state.root && saved) {
    publish(saved)
  } else if (state.root && storage) {
    saveBotTileState(storage, currentWindowKey(), state)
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
