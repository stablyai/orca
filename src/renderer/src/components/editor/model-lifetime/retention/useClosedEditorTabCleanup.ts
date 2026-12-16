import { useEffect, useRef } from 'react'
import type { StoreApi } from 'zustand'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import { editorBufferRouteEpochOf } from '@/store/slices/editor/buffers/editor-buffer-identity-cache'
import { isKeptEditorBufferView } from '@/store/slices/editor/buffers/editor-buffer-kept'
import { getEditorModelOwnerKey } from '../identity/editor-model-owner'
import { toEditorModelUriWith } from '../identity/editor-model-uri-core'
import type { ClosedEditorTab } from './closed-editor-tab-disposal'
import { disposeRegisteredGitGraphHistory } from '../../git-graph/git-graph-disposer-registry'

const IMPORT_RETRY_DELAYS_MS = [250, 500, 1_000, 2_000, 5_000] as const
const EXHAUSTED_RETRY_COOLDOWN_MS = 60_000
const MAX_BOOTSTRAP_CLOSED_TABS = 256

type CleanupHandle = {
  activate: () => void
  dispose: () => void
}

type TrackedOpenFile = Pick<OpenFile, 'id' | 'mode' | 'filePath'> & {
  modelOwnerKey: string
}

function loadClosedEditorTabController() {
  return import('./closed-editor-tab-controller')
}

function closedDescriptorKey(tab: ClosedEditorTab): string {
  return JSON.stringify([tab.id, tab.mode, tab.filePath, tab.modelOwnerKey])
}

function createLazyClosedEditorTabCleanup(store: StoreApi<AppState>): CleanupHandle {
  let disposed = false
  let loading = false
  let attached = false
  let retryAttempt = 0
  let retryExhaustedAt: number | null = null
  let retryTimer: number | null = null
  let detachController: (() => void) | null = null
  let unsubscribeBootstrapStore: (() => void) | null = null
  // Keep only compact 4-string descriptors during bootstrap — never retain AppState graphs.
  let trackedFiles: Map<string, TrackedOpenFile> | null = null
  let lastOpenFiles: OpenFile[] | null = null
  let lastBufferIdOf: AppState['editorBufferIdOf'] | undefined = undefined
  let lastRouteEpoch: object | null = null
  const closedDuringBootstrap = new Map<string, ClosedEditorTab>()

  const clearRetryTimer = (): void => {
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const snapshotTrackedFiles = (state: AppState): Map<string, TrackedOpenFile> => {
    const map = new Map<string, TrackedOpenFile>()
    for (const file of state.openFiles) {
      map.set(file.id, {
        id: file.id,
        mode: file.mode,
        filePath: file.filePath,
        modelOwnerKey: getEditorModelOwnerKey(file, state)
      })
    }
    return map
  }

  const fallbackDisposeClosedTabs = (state: AppState): void => {
    const registry = editorModelRegistry.get()
    if (!registry || closedDuringBootstrap.size === 0) {
      return
    }
    const openEditUris = new Set(
      state.openFiles
        .filter((file) => file.mode === 'edit')
        .map((file) =>
          toEditorModelUriWith(registry.Uri, file.filePath, getEditorModelOwnerKey(file, state))
        )
    )
    for (const [key, tab] of closedDuringBootstrap) {
      if (tab.mode !== 'edit' || isKeptEditorBufferView(state.editorBufferKept, tab.id)) {
        continue
      }
      const uri = toEditorModelUriWith(registry.Uri, tab.filePath, tab.modelOwnerKey)
      if (openEditUris.has(uri)) {
        closedDuringBootstrap.delete(key)
        continue
      }
      const model = registry.editor.getModel(registry.Uri.parse(uri))
      if (!model || model.isDisposed()) {
        closedDuringBootstrap.delete(key)
      } else if (!model.isAttachedToEditor()) {
        model.dispose()
        closedDuringBootstrap.delete(key)
      }
    }
  }

  const recordBootstrapDiff = (state: AppState): boolean => {
    const routeEpoch = editorBufferRouteEpochOf(state)
    if (
      trackedFiles !== null &&
      state.openFiles === lastOpenFiles &&
      state.editorBufferIdOf === lastBufferIdOf &&
      routeEpoch === lastRouteEpoch
    ) {
      return false
    }
    lastOpenFiles = state.openFiles
    lastBufferIdOf = state.editorBufferIdOf
    lastRouteEpoch = routeEpoch
    if (!trackedFiles) {
      trackedFiles = snapshotTrackedFiles(state)
      return false
    }
    if (trackedFiles.size === 0 && state.openFiles.length === 0) {
      return false
    }
    const nextTracked = snapshotTrackedFiles(state)
    let recordedClose = false
    for (const [id, previous] of trackedFiles) {
      const live = nextTracked.get(id)
      if (
        !live ||
        live.mode !== previous.mode ||
        live.filePath !== previous.filePath ||
        (previous.mode === 'edit' && live.modelOwnerKey !== previous.modelOwnerKey)
      ) {
        if (previous.mode === 'git-graph' && live?.mode !== 'git-graph') {
          disposeRegisteredGitGraphHistory(id)
        }
        const key = closedDescriptorKey(previous)
        if (
          !closedDuringBootstrap.has(key) &&
          closedDuringBootstrap.size >= MAX_BOOTSTRAP_CLOSED_TABS
        ) {
          const oldest = closedDuringBootstrap.keys().next().value
          if (oldest !== undefined) {
            closedDuringBootstrap.delete(oldest)
          }
        }
        closedDuringBootstrap.set(key, previous)
        recordedClose = true
      }
    }
    trackedFiles = nextTracked
    return recordedClose
  }

  const ensureBootstrapStoreSubscription = (): void => {
    if (unsubscribeBootstrapStore || attached || disposed) {
      return
    }
    // Capture synchronous open/close sequences (e.g. [A] -> [A,B] -> [A]) without retaining AppState snapshots.
    unsubscribeBootstrapStore = store.subscribe(() => {
      const state = store.getState()
      const recordedClose = recordBootstrapDiff(state)
      if (retryAttempt >= IMPORT_RETRY_DELAYS_MS.length) {
        if (recordedClose) {
          fallbackDisposeClosedTabs(state)
          // After retry exhaustion, allow at most one recovery probe per cooldown window instead of resetting the full backoff.
          if (
            !loading &&
            retryTimer === null &&
            retryExhaustedAt !== null &&
            Date.now() - retryExhaustedAt >= EXHAUSTED_RETRY_COOLDOWN_MS
          ) {
            retryExhaustedAt = Date.now()
            startLoading()
          }
        }
        return
      }
      if (!loading && !attached && !disposed && retryTimer === null) {
        startLoading()
      }
    })
  }

  const scheduleRetry = (): void => {
    if (disposed || attached || retryTimer !== null) {
      return
    }
    if (retryAttempt >= IMPORT_RETRY_DELAYS_MS.length) {
      retryExhaustedAt = Date.now()
      fallbackDisposeClosedTabs(store.getState())
      return
    }
    const delay = IMPORT_RETRY_DELAYS_MS[retryAttempt]!
    retryAttempt += 1
    retryTimer = window.setTimeout(() => {
      retryTimer = null
      if (!disposed && !attached && !loading) {
        startLoading()
      }
    }, delay)
  }

  const startLoading = (): void => {
    if (disposed || loading || attached) {
      return
    }
    loading = true
    void loadClosedEditorTabController().then(
      ({ attachClosedEditorTabCleanup }) => {
        loading = false
        if (disposed) {
          return
        }
        attached = true
        clearRetryTimer()
        unsubscribeBootstrapStore?.()
        unsubscribeBootstrapStore = null
        unsubscribeRegistry()
        recordBootstrapDiff(store.getState())
        const closedTabs = [...closedDuringBootstrap.values()]
        closedDuringBootstrap.clear()
        trackedFiles = null
        lastOpenFiles = null
        lastBufferIdOf = undefined
        lastRouteEpoch = null
        detachController = attachClosedEditorTabCleanup(store, editorModelRegistry, closedTabs)
      },
      () => {
        loading = false
        scheduleRetry()
      }
    )
  }

  const activate = (): void => {
    if (disposed || attached) {
      return
    }
    recordBootstrapDiff(store.getState())
    ensureBootstrapStoreSubscription()
    if (retryTimer === null && retryAttempt < IMPORT_RETRY_DELAYS_MS.length) {
      startLoading()
    }
  }

  const unsubscribeRegistry = editorModelRegistry.subscribe(() => {
    if (editorModelRegistry.get() !== null) {
      retryAttempt = 0
      activate()
    }
  })

  if (editorModelRegistry.get() !== null) {
    activate()
  }

  return {
    activate,
    dispose: () => {
      disposed = true
      clearRetryTimer()
      unsubscribeBootstrapStore?.()
      unsubscribeBootstrapStore = null
      unsubscribeRegistry()
      closedDuringBootstrap.clear()
      trackedFiles = null
      lastOpenFiles = null
      lastBufferIdOf = undefined
      lastRouteEpoch = null
      detachController?.()
      detachController = null
    }
  }
}

/** Defer loading Monaco URI / closed-tab cleanup until an editor tab opens or Monaco registers. */
export function useClosedEditorTabCleanup(): void {
  const hasOpenFiles = useAppStoreKey('openFiles', (openFiles) => openFiles.length > 0)
  const handleRef = useRef<CleanupHandle | null>(null)

  useEffect(() => {
    const handle = createLazyClosedEditorTabCleanup(useAppStore)
    handleRef.current = handle
    if (useAppStore.getState().openFiles.length > 0) {
      handle.activate()
    }
    return () => {
      handle.dispose()
      if (handleRef.current === handle) {
        handleRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (hasOpenFiles) {
      handleRef.current?.activate()
    }
  }, [hasOpenFiles])
}
