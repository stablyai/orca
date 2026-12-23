import { create } from 'zustand'
import { EDITOR_FOCUS_REQUEST_TTL_MS } from '@/store/slices/editor/types/pending-editor-reveal'

/** One pending jump to an editor-defined target inside a plugin custom editor tab. */
export type PendingPluginEditorNavigation = {
  locator: string
  /** Monotonic token so navigating to the same locator twice still re-triggers it. */
  nonce: number
  viewStateId?: string
  expiresAt: number
}

const MAX_PENDING_ENTRIES = 64
let nextNonce = 1

export const usePluginEditorNavigationStore = create<{
  byFileId: Record<string, PendingPluginEditorNavigation>
}>(() => ({
  byFileId: {}
}))

/** Schedules a custom-editor navigation for `fileId`; expires automatically if never consumed. */
export function requestPluginEditorNavigation(
  fileId: string,
  locator: string,
  viewStateId?: string
): void {
  if (!fileId || !locator) {
    return
  }
  const now = Date.now()
  const entry: PendingPluginEditorNavigation = {
    locator,
    nonce: nextNonce++,
    ...(viewStateId ? { viewStateId } : {}),
    expiresAt: now + EDITOR_FOCUS_REQUEST_TTL_MS
  }
  usePluginEditorNavigationStore.setState((state) => {
    const next: Record<string, PendingPluginEditorNavigation> = {}
    for (const [key, value] of Object.entries(state.byFileId)) {
      if (key !== fileId && value.expiresAt > now) {
        next[key] = value
      }
    }
    const keys = Object.keys(next)
    if (keys.length >= MAX_PENDING_ENTRIES) {
      for (const staleKey of keys.slice(0, keys.length - MAX_PENDING_ENTRIES + 1)) {
        delete next[staleKey]
      }
    }
    next[fileId] = entry
    return { byFileId: next }
  })
}

/** Clears the pending navigation only if it still matches `nonce`, so newer jumps survive. */
export function clearPluginEditorNavigation(fileId: string, nonce: number): void {
  usePluginEditorNavigationStore.setState((state) => {
    const current = state.byFileId[fileId]
    if (!current || current.nonce !== nonce) {
      return state
    }
    const next = { ...state.byFileId }
    delete next[fileId]
    return { byFileId: next }
  })
}

/** Subscribes only to this file's pending custom-editor navigation entry. */
export function usePendingPluginEditorNavigation(
  fileId: string | undefined,
  viewStateId?: string
): PendingPluginEditorNavigation | null {
  return usePluginEditorNavigationStore((state) => {
    if (fileId === undefined) {
      return null
    }
    const entry = state.byFileId[fileId]
    if (!entry) {
      return null
    }
    if (entry.viewStateId && entry.viewStateId !== viewStateId) {
      return null
    }
    return entry
  })
}
