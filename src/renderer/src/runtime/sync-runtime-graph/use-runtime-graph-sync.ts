import {
  rendererStatusBackendReady,
  startRendererStatusPublication
} from '../agent-status/renderer-status-publication'
import { useEffect } from 'react'
import { getSystemPrefersDarkSnapshot } from '../../hooks/theme/use-system-prefers-dark'
import { graphState, resetRuntimeGraphSyncForBackendRestart } from './graph-state'
import { resetAppliedOrchestrationRevision } from './orchestration-graph-revision'
import {
  canSkipRuntimeMobileSessionSyncKeyBuild,
  getRuntimeMobileSessionSyncKey,
  runtimeMobileSessionSyncKeysEqual
} from './sync-key'
import {
  scheduleRuntimeGraphSync,
  setRuntimeGraphStoreStateGetter,
  setRuntimeGraphSyncEnabled
} from './graph-sync-scheduler'
import { activeChatFoldersByWorkspace } from './active-chat-folder-publication'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { useAppStore } from '../../store/index'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import { structuralValuesEqual } from '../../../../shared/collections/structural-value-equality'
import { isPairedWebClientWindow } from '../../app-shell/chrome/desktop-window-chrome'

/** What places a chat: the host's pin and the workspace row can land after the tab they describe. */
const CHAT_FOLDER_FIELDS = [
  'structuredSessionLaunchDirectoryByTabId',
  'worktreesByRepo',
  'detectedWorktreesByRepo',
  'folderWorkspaces',
  'floatingWorkspacePath'
] as const

/** Keeps the mobile runtime graph republished as the store's session-visible state changes. */
export function useRuntimeGraphSync(): void {
  const workspaceSessionReady = useAppStoreKey('workspaceSessionReady')

  useEffect(() => {
    setRuntimeGraphStoreStateGetter(useAppStore.getState)
    return () => {
      setRuntimeGraphStoreStateGetter(null)
    }
  }, [])

  useEffect(() => {
    let previousKey = getRuntimeMobileSessionSyncKey(useAppStore.getState())
    return useAppStore.subscribe((state, previousState) => {
      // Read cached dark-mode state; allocating matchMedia on every store mutation creates garbage.
      const systemPrefersDark = getSystemPrefersDarkSnapshot()
      // Skip key construction when every input reference is unchanged; mirror getRuntimeMobileSessionSyncKey’s fields.
      if (
        canSkipRuntimeMobileSessionSyncKeyBuild(
          state,
          previousState,
          systemPrefersDark,
          previousKey.systemPrefersDark
        )
      ) {
        return
      }
      const nextKey = getRuntimeMobileSessionSyncKey(
        state,
        previousState,
        previousKey,
        systemPrefersDark
      )
      if (runtimeMobileSessionSyncKeysEqual(nextKey, previousKey)) {
        return
      }
      previousKey = nextKey
      scheduleRuntimeGraphSync()
    })
  }, [])

  useEffect(
    () =>
      useAppStore.subscribe((state, previousState) => {
        // Publish project-catalog changes to paired phones.
        if (
          state.repos !== previousState.repos ||
          state.projects !== previousState.projects ||
          state.projectHostSetups !== previousState.projectHostSetups ||
          state.projectOrderBy !== previousState.projectOrderBy ||
          state.projectGroups !== previousState.projectGroups
        ) {
          scheduleRuntimeGraphSync()
        }
      }),
    []
  )

  useEffect(() => {
    if (!isMainWindow()) {
      return
    }
    return subscribeAppStoreKeys(CHAT_FOLDER_FIELDS, () => {
      const folders = activeChatFoldersByWorkspace(useAppStore.getState())
      if (!structuralValuesEqual(folders, graphState.publishedChatFolders)) {
        scheduleRuntimeGraphSync()
      }
    })
  }, [])

  useEffect(() => {
    // Why: a paired web client has no local main to publish status to.
    const stopStatusPublication =
      workspaceSessionReady && !isPairedWebClientWindow()
        ? startRendererStatusPublication(useAppStore, scheduleRuntimeGraphSync)
        : undefined
    const unsubscribeBackendReady =
      workspaceSessionReady && !isPairedWebClientWindow()
        ? window.api?.agentStatus?.onBackendReady?.(() => {
            resetRuntimeGraphSyncForBackendRestart()
            resetAppliedOrchestrationRevision()
            rendererStatusBackendReady()
            scheduleRuntimeGraphSync()
          })
        : undefined
    setRuntimeGraphSyncEnabled(workspaceSessionReady)
    return () => {
      unsubscribeBackendReady?.()
      stopStatusPublication?.()
      setRuntimeGraphSyncEnabled(false)
    }
  }, [workspaceSessionReady])
}
