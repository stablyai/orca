import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import {
  ORCA_EDITOR_FILE_SAVED_EVENT,
  type EditorFileSavedDetail
} from '@/components/editor/autosave/editor-autosave'
import {
  inferFileCategory,
  resolveCurrentActivityEvent,
  resolveOpenProjects,
  resolveWorkspaceContext
} from './wakatime-activity-resolver'
import { subscribeWakaTimeEditorSignal } from './wakatime-editor-signal'

const RAPID_SWITCH_WINDOW_MS = 10_000
const RAPID_SWITCH_THRESHOLD = 3
const INTERACTION_THROTTLE_MS = 15_000
const EDITOR_SIGNAL_DEBOUNCE_MS = 150

export function WakaTimeActivityBridge(): null {
  useEffect(() => {
    const api = window.api.wakatime
    if (!api) {
      return
    }

    let windowFocused = typeof document !== 'undefined' ? document.hasFocus() : true
    let lastInteractionEmitAt = 0
    let lastObservedKey = ''
    let lastOpenProjectsKey = ''
    let editorDebounceTimer: ReturnType<typeof setTimeout> | null = null
    const recentSwitchTimestamps: number[] = []

    const syncOpenProjectsIfChanged = (): void => {
      const openProjects = resolveOpenProjects(useAppStore.getState())
      const nextKey = openProjects
        .map((item) => `${item.projectFolder}|${item.branch ?? ''}`)
        .sort()
        .join('\n')
      if (nextKey === lastOpenProjectsKey) {
        return
      }
      lastOpenProjectsKey = nextKey
      api.syncOpenProjects(openProjects)
    }

    const emitCurrentContext = (isRapidTabSwitching = false): void => {
      if (!windowFocused || document.visibilityState === 'hidden') {
        return
      }
      const event = resolveCurrentActivityEvent(useAppStore.getState(), { isRapidTabSwitching })
      if (event) {
        api.recordActivity(event)
      }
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
        const ctx = resolveWorkspaceContext(state, signal.worktreeId)
        const openFile = state.openFiles.find((f) => f.filePath === signal.filePath)
        const isReading = signal.kind === 'read'
        api.recordActivity({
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
        })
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
      const ctx = resolveWorkspaceContext(state, file.worktreeId)
      const linesInFile = detail.content ? detail.content.split(/\r?\n/).length : undefined
      api.recordActivity({
        entity: file.filePath,
        entityType: 'file',
        category: inferFileCategory(file.filePath, file.mode),
        source: 'editor-save',
        isWrite: true,
        linesInFile,
        language: file.language,
        ...ctx
      })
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
