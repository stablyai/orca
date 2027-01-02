import { useEffect } from 'react'
import { startAiVaultTabTitleSync } from '@/lib/agent-session/history/title-sync/ai-vault-tab-title-sync'
import {
  hasInputBeenQuietFor,
  scheduleAfterInputQuiet
} from '@/lib/window-activity/input-quiet-scheduler'
import { useAppStore } from '@/store/index'
import { getAppLiveTabTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'
import {
  readRuntimeStatuses,
  subscribeAppStoreWithStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'

const TITLE_SYNC_DELAY_MS = 1_000
const TITLE_SYNC_QUIET_MS = 1_500
const TITLE_SYNC_IDLE_TIMEOUT_MS = 3_000

export function AiVaultTabTitleSyncGate(): null {
  useEffect(
    () =>
      startAiVaultTabTitleSync({
        getState: useAppStore.getState,
        subscribe: subscribeAppStoreWithStatuses,
        subscribeLiveTitles: (listener) =>
          getAppLiveTabTitleStore()?.subscribeAny((tabIds, source) => {
            if (tabIds && source === 'live') {
              listener(tabIds)
            }
          }) ?? (() => {}),
        readStatuses: readRuntimeStatuses,
        isInputQuiet: hasInputBeenQuietFor,
        resolveSessionTitles: (args) => window.api.aiVault.resolveSessionTitles(args),
        scheduleReconcile: (callback) =>
          scheduleAfterInputQuiet(callback, {
            delayMs: TITLE_SYNC_DELAY_MS,
            quietMs: TITLE_SYNC_QUIET_MS,
            idleTimeoutMs: TITLE_SYNC_IDLE_TIMEOUT_MS
          })
      }),
    []
  )
  return null
}
