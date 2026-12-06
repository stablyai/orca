import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import {
  ORCA_EDITOR_FILE_SAVED_EVENT,
  type EditorFileSavedDetail
} from '@/components/editor/autosave/editor-autosave'
import type { WakaTimeActivityEvent } from '../../../../shared/wakatime/wakatime-types'
import {
  inferFileCategory,
  resolveOpenProjects,
  resolveRoutedCurrentActivityEvent,
  resolveWorkspaceContext
} from './wakatime-activity-resolver'
import { subscribeWakaTimeEditorSignal } from './wakatime-editor-signal'
import {
  recordWakaTimeActivityForHost,
  syncWakaTimeOpenProjectsForHost
} from './wakatime-host-client'
import {
  partitionWakaTimeOpenProjects,
  resolveWakaTimeActivityRoute
} from './wakatime-host-routing'
import { startWakaTimeRemoteHostSync } from './wakatime-remote-host-sync'
import {
  doesRemoteHostOwnWakaTime,
  getRemoteOwnedWakaTimeHostIds,
  getWakaTimeHostStatusEntry,
  subscribeWakaTimeHostOwnership
} from './wakatime-status-store'

const RAPID_SWITCH_WINDOW_MS = 10_000
const RAPID_SWITCH_THRESHOLD = 3
const INTERACTION_THROTTLE_MS = 15_000
const EDITOR_SIGNAL_DEBOUNCE_MS = 150

export function WakaTimeActivityBridge(): null {
  useEffect(() => {
    const stopRemoteHostSync = startWakaTimeRemoteHostSync()

    let windowFocused = typeof document !== 'undefined' ? document.hasFocus() : true
    let lastInteractionEmitAt = 0
    let lastObservedKey = ''
    let lastOpenProjectsKey = ''
    const syncedRemoteProjectHosts = new Set<string>()
    let activeRemoteProjectHosts = new Set<string>()
    let editorDebounceTimer: ReturnType<typeof setTimeout> | null = null
    const recentSwitchTimestamps: number[] = []

    const emitRoutedActivity = (
      event: WakaTimeActivityEvent,
      environmentId: string | undefined
    ): void => {
      const routed = resolveWakaTimeActivityRoute(
        event,
        environmentId,
        doesRemoteHostOwnWakaTime,
        (envId) =>
          getWakaTimeHostStatusEntry({ kind: 'environment', environmentId: envId }).snapshot
            ?.browserTrackMode ?? 'domain'
      )
      recordWakaTimeActivityForHost(routed.target, routed.event)
    }

    const syncOpenProjectsIfChanged = (force = false): void => {
      const openProjects = resolveOpenProjects(useAppStore.getState())
      const partitioned = partitionWakaTimeOpenProjects(openProjects, doesRemoteHostOwnWakaTime)
      const remoteKey = [...partitioned.remoteProjectsByEnvironmentId.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(
          ([envId, list]) =>
            `${envId}:${list
              .map((item) => `${item.project}|${item.projectFolder}|${item.branch ?? ''}`)
              .sort()
              .join(',')}`
        )
        .join('\n')
      const localKey = partitioned.localProjects
        .map(
          (item) =>
            `${item.hostId ?? ''}|${item.project}|${item.projectFolder}|${item.branch ?? ''}|${item.isRemote ? '1' : '0'}`
        )
        .sort()
        .join(',')
      const nextKey = `${localKey}\n---\n${remoteKey}`
      if (!force && nextKey === lastOpenProjectsKey) {
        return
      }
      lastOpenProjectsKey = nextKey
      void syncWakaTimeOpenProjectsForHost({ kind: 'local' }, partitioned.localProjects)

      const markRetryNeeded = (): void => {
        if (lastOpenProjectsKey === nextKey) {
          lastOpenProjectsKey = ''
        }
      }

      activeRemoteProjectHosts = new Set(partitioned.remoteProjectsByEnvironmentId.keys())
      for (const [environmentId, list] of partitioned.remoteProjectsByEnvironmentId.entries()) {
        syncedRemoteProjectHosts.add(environmentId)
        void syncWakaTimeOpenProjectsForHost({ kind: 'environment', environmentId }, list).then(
          (ok) => {
            if (!ok) {
              markRetryNeeded()
            }
          }
        )
      }
      for (const previousEnvId of syncedRemoteProjectHosts) {
        if (!partitioned.remoteProjectsByEnvironmentId.has(previousEnvId)) {
          void syncWakaTimeOpenProjectsForHost(
            { kind: 'environment', environmentId: previousEnvId },
            []
          ).then((ok) => {
            if (ok) {
              if (!activeRemoteProjectHosts.has(previousEnvId)) {
                syncedRemoteProjectHosts.delete(previousEnvId)
              }
            } else {
              markRetryNeeded()
            }
          })
        }
      }
    }

    const emitCurrentContext = (isRapidTabSwitching = false): void => {
      if (!windowFocused || document.visibilityState === 'hidden') {
        return
      }
      const resolved = resolveRoutedCurrentActivityEvent(useAppStore.getState(), {
        isRapidTabSwitching
      })
      if (resolved) {
        emitRoutedActivity(resolved.event, resolved.environmentId)
      }
    }

    const syncRemoteOwnedHosts = (): void => {
      window.api.wakatime?.setRemoteOwnedHosts(getRemoteOwnedWakaTimeHostIds())
    }

    const unsubscribeOwnership = subscribeWakaTimeHostOwnership(() => {
      syncRemoteOwnedHosts()
      syncOpenProjectsIfChanged(true)
    })
    if (getRemoteOwnedWakaTimeHostIds().length > 0) {
      syncRemoteOwnedHosts()
    }

    const unsubscribeEditorSignal = subscribeWakaTimeEditorSignal((signal) => {
      if (!windowFocused || document.visibilityState === 'hidden') {
        return
      }
      if (editorDebounceTimer) {
        clearTimeout(editorDebounceTimer)
      }
      editorDebounceTimer = setTimeout(() => {
        editorDebounceTimer = null
        const state = useAppStore.getState()
        const { environmentId, ...ctx } = resolveWorkspaceContext(state, signal.worktreeId)
        const openFile = state.openFiles.find((f) => f.filePath === signal.filePath)
        const isReading = signal.kind === 'read'
        emitRoutedActivity(
          {
            entity: signal.filePath,
            entityType: 'file',
            category: inferFileCategory(signal.filePath, openFile?.mode, isReading),
            source: isReading ? 'editor-read' : 'editor',
            lineNumber: signal.lineNumber,
            cursorPos: signal.cursorPos,
            linesInFile: signal.linesInFile,
            language: signal.language ?? openFile?.language,
            isUnsavedEntity: openFile?.isDirty || undefined,
            ...ctx
          },
          environmentId
        )
      }, EDITOR_SIGNAL_DEBOUNCE_MS)
    })

    const onFileSaved = (rawEvent: Event): void => {
      if (!(rawEvent instanceof CustomEvent)) {
        return
      }
      const detail: Partial<EditorFileSavedDetail> | null =
        rawEvent.detail && typeof rawEvent.detail === 'object' ? rawEvent.detail : null
      if (!detail?.fileId) {
        return
      }
      const state = useAppStore.getState()
      const file = state.openFiles.find((f) => f.id === detail.fileId)
      if (!file) {
        return
      }
      const { environmentId, ...ctx } = resolveWorkspaceContext(state, file.worktreeId)
      const linesInFile = detail.content ? detail.content.split(/\r?\n/).length : undefined
      emitRoutedActivity(
        {
          entity: file.filePath,
          entityType: 'file',
          category: inferFileCategory(file.filePath, file.mode),
          source: 'editor-save',
          isWrite: true,
          linesInFile,
          language: file.language,
          ...ctx
        },
        environmentId
      )
    }

    const unsubscribeStore = useAppStore.subscribe((state) => {
      syncOpenProjectsIfChanged()
      const worktreeId = state.activeWorktreeId
      const activeTab = worktreeId ? state.getActiveTab(worktreeId) : null
      const browserUrl =
        activeTab?.contentType === 'browser'
          ? (state.browserPagesByWorkspace[activeTab.entityId]?.[0]?.url ?? '')
          : ''
      const nextKey = `${state.activeView}|${worktreeId ?? ''}|${activeTab?.id ?? ''}|${state.activeFileId ?? ''}|${browserUrl}`
      if (nextKey === lastObservedKey) {
        return
      }
      lastObservedKey = nextKey

      const now = Date.now()
      recentSwitchTimestamps.push(now)
      while (
        recentSwitchTimestamps.length > 0 &&
        now - recentSwitchTimestamps[0] > RAPID_SWITCH_WINDOW_MS
      ) {
        recentSwitchTimestamps.shift()
      }
      emitCurrentContext(recentSwitchTimestamps.length >= RAPID_SWITCH_THRESHOLD)
    })

    const onWindowInteraction = (): void => {
      if (!windowFocused || document.visibilityState === 'hidden') {
        return
      }
      const now = Date.now()
      if (now - lastInteractionEmitAt < INTERACTION_THROTTLE_MS) {
        return
      }
      lastInteractionEmitAt = now
      syncOpenProjectsIfChanged()
      emitCurrentContext(false)
    }

    const onFocus = (): void => {
      windowFocused = true
      syncOpenProjectsIfChanged()
      emitCurrentContext(false)
    }

    const onBlur = (): void => {
      windowFocused = false
    }

    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible' && document.hasFocus()) {
        windowFocused = true
        syncOpenProjectsIfChanged()
        emitCurrentContext(false)
      }
    }

    window.addEventListener(ORCA_EDITOR_FILE_SAVED_EVENT, onFileSaved)
    window.addEventListener('keydown', onWindowInteraction, { passive: true, capture: true })
    window.addEventListener('pointerdown', onWindowInteraction, { passive: true, capture: true })
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onVisibilityChange)

    syncOpenProjectsIfChanged()
    emitCurrentContext(false)

    return () => {
      if (editorDebounceTimer) {
        clearTimeout(editorDebounceTimer)
      }
      stopRemoteHostSync()
      unsubscribeOwnership()
      unsubscribeEditorSignal()
      unsubscribeStore()
      window.removeEventListener(ORCA_EDITOR_FILE_SAVED_EVENT, onFileSaved)
      window.removeEventListener('keydown', onWindowInteraction, { capture: true })
      window.removeEventListener('pointerdown', onWindowInteraction, { capture: true })
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  return null
}
