import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useAgentPaneThreads } from '@/components/activity/threads/use-agent-pane-threads'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT,
  sameMenuBarActivitySnapshot,
  type MenuBarActivitySnapshot
} from '../../../../shared/tray/menu-bar-activity-types'
import { buildMenuBarActivitySnapshot } from './menu-bar-activity-selector'
import type { Bot } from '../../../../shared/bot-types'

const NO_BOTS: readonly Bot[] = []

function setMenuBarActivitySnapshotBestEffort(snapshot: MenuBarActivitySnapshot): void {
  const setSnapshot = window.api?.app?.setMenuBarActivitySnapshot
  if (!setSnapshot) {
    return
  }
  void setSnapshot(snapshot).catch(() => {
    // Menu bar sync is best-effort chrome; stale state must not affect app use.
  })
}

export function clearMenuBarActivitySnapshotBestEffort(): void {
  setMenuBarActivitySnapshotBestEffort(EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT)
}

/** Mounted only while macOS menu bar activity display is enabled; shares the Activity list's thread pipeline. */
export function ActiveMenuBarActivitySync(): null {
  const showChildAgents = useAppStoreKey('agentsShowChildAgents')
  const { storeData, allThreads, visibleThreads } = useAgentPaneThreads({
    query: '',
    readFilter: 'all',
    groupBy: 'none',
    selectedPaneKey: null,
    showChildAgents
  })
  const botsEnabled = useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsEnabled)
  const allBots = useSyncExternalStore(subscribeToBotChanges, readBots)
  const bots = botsEnabled ? allBots : NO_BOTS

  const snapshot = useMemo(
    () =>
      buildMenuBarActivitySnapshot({
        threads: visibleThreads,
        lineageThreads: allThreads,
        showChildAgents,
        bots,
        defaultHostId: storeData.defaultHostId
      }),
    [visibleThreads, allThreads, showChildAgents, bots, storeData.defaultHostId]
  )

  const lastSentRef = useRef<MenuBarActivitySnapshot | null>(null)
  useEffect(() => {
    if (sameMenuBarActivitySnapshot(lastSentRef.current, snapshot)) {
      return
    }
    lastSentRef.current = snapshot
    setMenuBarActivitySnapshotBestEffort(snapshot)
  }, [snapshot])
  useEffect(() => {
    return () => {
      lastSentRef.current = null
      clearMenuBarActivitySnapshotBestEffort()
    }
  }, [])

  return null
}
