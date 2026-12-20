import { useEffect } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog'
import { openBotHome, openBotHomeTab } from '@/lib/bot-home-open'
import { botHostTarget } from '@/lib/bot-hosts'
import { openBotViewChatTab } from '@/lib/bot-view/bot-view-local-tabs'
import { isBotViewWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys, type AppStoreKey } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  buildBotViewWindowPayload,
  findActiveBotForState,
  getLoadedBotViewInitialPayload,
  hasLoadedBotViewInitialPayload
} from './bot-view-window-state'

export {
  applyBotViewWindowPayloadToStore,
  buildBotViewWindowPayload,
  hydrateBotViewWindowStartupState
} from './bot-view-window-state'

const SAVE_DEBOUNCE_MS = 200

const PERSISTED_KEYS: readonly AppStoreKey[] = [
  'workspaceSessionReady',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'unifiedTabsByWorktree',
  'groupsByWorktree',
  'activeGroupIdByWorktree',
  'layoutByWorktree',
  'folderWorkspaces'
]

function startBotViewWindowPersistence(): () => void {
  let disposed = false
  let activatedInitial = false
  let activatingInitial = false
  let fetchedRemoteFoldersForHost: string | null = null
  let lastTitle: string | null = null
  let saveTimer: ReturnType<typeof setTimeout> | null = null

  const syncTitle = (): void => {
    const updateTitle = window.api?.ownership?.updateBotViewTitle
    if (!updateTitle) {
      return
    }
    const bot = findActiveBotForState(useAppStore.getState(), readBots())
    const nextTitle = bot ? `${bot.name} — Orca` : 'Orca'
    if (nextTitle !== lastTitle) {
      lastTitle = nextTitle
      void updateTitle(nextTitle).catch(() => {})
    }
  }

  const flushSave = (): void => {
    if (saveTimer !== null) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    const save = window.api?.ownership?.saveBotViewState
    if (!save || !hasLoadedBotViewInitialPayload()) {
      return
    }
    const state = useAppStore.getState()
    if (!state.workspaceSessionReady) {
      return
    }
    const payload = buildBotViewWindowPayload(state, readBots())
    void save(payload).catch((error: unknown) => {
      console.warn('[bot-view] Failed to save bot view state:', error)
    })
  }

  const scheduleSave = (): void => {
    if (saveTimer !== null) {
      clearTimeout(saveTimer)
    }
    saveTimer = setTimeout(() => {
      saveTimer = null
      flushSave()
    }, SAVE_DEBOUNCE_MS)
  }

  const tryActivateInitialTarget = (): void => {
    if (disposed || activatedInitial || activatingInitial || !hasLoadedBotViewInitialPayload()) {
      return
    }
    const state = useAppStore.getState()
    if (!state.workspaceSessionReady) {
      return
    }
    const target = getLoadedBotViewInitialPayload()?.activeBot
    if (!target) {
      const firstBot = readBots()[0]
      if (!firstBot) {
        return
      }
      activatedInitial = true
      void openBotHomeTab(firstBot)
      syncTitle()
      return
    }
    const bots = readBots()
    const bot = bots.find(
      (entry) =>
        entry.hostId === target.hostId &&
        (entry.id === target.botId ||
          folderWorkspaceKey(entry.folderWorkspaceId) === target.homeWorkspaceKey)
    )
    if (!bot) {
      return
    }
    const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)
    const hasFolder = selectFolderWorkspaces(state).some(
      (folder) =>
        folderWorkspaceKey(folder.id) === homeKey &&
        (folder.executionHostId ?? LOCAL_EXECUTION_HOST_ID) === bot.hostId
    )
    if (!hasFolder && bot.hostId !== LOCAL_EXECUTION_HOST_ID) {
      if (fetchedRemoteFoldersForHost !== bot.hostId) {
        fetchedRemoteFoldersForHost = bot.hostId
        void state
          .fetchFolderWorkspaces({
            runtimeEnvironmentId: runtimeTargetEnvironmentId(botHostTarget(bot.hostId))
          })
          .then(() => tryActivateInitialTarget())
          .catch(() => {})
      }
      return
    }
    activatingInitial = true
    try {
      const opened = openBotHome(bot)
      if (!opened) {
        return
      }
      activatedInitial = true
      const existingTabs = useAppStore.getState().unifiedTabsByWorktree[homeKey] ?? []
      if (target.sessionId) {
        openBotViewChatTab({
          worktreeId: homeKey,
          executionHostId: bot.hostId,
          sessionId: target.sessionId,
          agent: bot.agent,
          activate: true
        })
      } else if (existingTabs.length === 0) {
        void openBotHomeTab(bot)
      }
      syncTitle()
      scheduleSave()
    } finally {
      activatingInitial = false
    }
  }

  let lastActiveWorktreeId = useAppStore.getState().activeWorktreeId
  const unsubscribeStore = subscribeAppStoreKeys(PERSISTED_KEYS, () => {
    tryActivateInitialTarget()
    syncTitle()
    const nextActiveWorktreeId = useAppStore.getState().activeWorktreeId
    if (nextActiveWorktreeId !== lastActiveWorktreeId) {
      lastActiveWorktreeId = nextActiveWorktreeId
      flushSave()
    } else {
      scheduleSave()
    }
  })

  const unsubscribeBots = subscribeToBotChanges(() => {
    tryActivateInitialTarget()
    syncTitle()
  })

  const onBeforeUnload = (): void => {
    flushSave()
  }
  window.addEventListener('beforeunload', onBeforeUnload)

  tryActivateInitialTarget()
  syncTitle()

  return () => {
    disposed = true
    if (saveTimer !== null) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    window.removeEventListener('beforeunload', onBeforeUnload)
    unsubscribeStore()
    unsubscribeBots()
  }
}

export function useBotViewWindowPersistence(): void {
  useEffect(() => {
    if (!isBotViewWindow()) {
      return
    }
    return startBotViewWindowPersistence()
  }, [])
}
