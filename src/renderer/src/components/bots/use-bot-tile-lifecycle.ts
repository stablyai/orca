import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  readBotHostIds,
  readUpdateNeededBotHosts,
  readBotHostListed,
  readBotHostState,
  isBotHostListingHydrated,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import { botTileLeaves, type BotTileWindowState } from '../../../../shared/bots/bot-tile-layout'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../shared/bot-types'
import { activateTileHome, reconcileBotTiles, restoreBotTiles } from './bot-tile-state'

function hostCatalogVersion(): string {
  return JSON.stringify([
    isBotHostListingHydrated(),
    readUpdateNeededBotHosts(),
    readBotHostIds().map((id) => [id, readBotHostState(id), readBotHostListed(id)])
  ])
}

export function useBotTileLifecycle(
  enabled: boolean,
  bots: readonly Bot[],
  layout: BotTileWindowState
): string {
  const ready = useAppStoreKey('workspaceSessionReady')
  const version = useSyncExternalStore(
    subscribeToBotChanges,
    hostCatalogVersion,
    hostCatalogVersion
  )
  const restoreFocus = useRef(true)
  useEffect(() => {
    if (!enabled || !ready || !isBotHostListingHydrated()) {
      return
    }
    restoreBotTiles()
    const hosts = new Set(readBotHostIds())
    reconcileBotTiles((hostId, botId) => {
      if (!hosts.has(hostId)) {
        return readUpdateNeededBotHosts().includes(hostId)
      }
      if (readBotHostState(hostId) !== 'live' || !readBotHostListed(hostId)) {
        return true
      }
      return bots.some((bot) => bot.hostId === hostId && bot.id === botId)
    })
  }, [enabled, ready, version, bots])
  useEffect(() => {
    if (
      !enabled ||
      !ready ||
      !isBotHostListingHydrated() ||
      !restoreFocus.current ||
      !layout.root
    ) {
      return
    }
    const leaf = botTileLeaves(layout.root).find((item) => item.paneId === layout.focusedPaneId)
    const bot = bots.find((item) => item.hostId === leaf?.hostId && item.id === leaf.botId)
    if (!bot) {
      return
    }
    restoreFocus.current = false
    const workspace = folderWorkspaceKey(bot.folderWorkspaceId)
    if (!getWorkspaceMarkerWindowKey(workspace, bot.hostId)) {
      activateTileHome(bot)
    }
  }, [enabled, ready, version, bots, layout])
  return version
}
