import type { BrowserWindow } from 'electron'
import { persistedUIValuesEqual } from '../../../shared/collections/persisted-ui-equality'
import {
  cloneWindowChromeUIState,
  mergeWindowChromeUIState,
  parseWindowChromeUIState,
  type WindowChromeUIState
} from '../../../shared/ui-chrome/window-chrome-ui-state'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import type { AppWindowEntry } from '../app-window-registry'
import {
  createTrackedWindowState,
  hasTrackedWindowKey,
  isTrackedWindowListEntry,
  type TrackedWindowState
} from './window-list-bounds-tracker'
import type { PlannedSecondaryRestoreWindow } from './window-list-types'

export type WindowListMetadata = {
  payload?: unknown
  hasPayload: boolean
  parentWindowKey?: string
  ui?: WindowChromeUIState
}

/** Per-window payload, nesting parent, and secondary chrome UI state tracked beside live bounds. */
export class WindowListMetadataStore {
  private readonly byKey = new Map<string, WindowListMetadata>()

  get(windowKey: string): WindowListMetadata | undefined {
    return this.byKey.get(windowKey)
  }

  asReadonlyMap(): ReadonlyMap<string, WindowListMetadata> {
    return this.byKey
  }

  setPayload(windowKey: string, payload: unknown, options?: { parentWindowKey?: string }): void {
    const existing = this.byKey.get(windowKey)
    const parentWindowKey =
      options && Object.hasOwn(options, 'parentWindowKey')
        ? options.parentWindowKey
        : existing?.parentWindowKey
    this.byKey.set(windowKey, {
      payload,
      hasPayload: payload !== undefined,
      ...(parentWindowKey !== undefined ? { parentWindowKey } : {}),
      ...(existing?.ui ? { ui: existing.ui } : {})
    })
  }

  getPayload(windowKey: string): unknown {
    return this.byKey.get(windowKey)?.payload
  }

  getUI(windowKey: string): WindowChromeUIState | undefined {
    const ui = this.byKey.get(windowKey)?.ui
    return ui ? cloneWindowChromeUIState(ui) : undefined
  }

  setUI(windowKey: string, ui: WindowChromeUIState | undefined): void {
    const existing = this.byKey.get(windowKey)
    const nextUI = ui && Object.keys(ui).length > 0 ? cloneWindowChromeUIState(ui) : undefined
    this.byKey.set(windowKey, {
      payload: existing?.payload,
      hasPayload: existing?.hasPayload ?? false,
      ...(existing?.parentWindowKey !== undefined
        ? { parentWindowKey: existing.parentWindowKey }
        : {}),
      ...(nextUI ? { ui: nextUI } : {})
    })
  }

  seedUI(windowKey: string, initialUI: WindowChromeUIState): WindowChromeUIState {
    if (windowKey === MAIN_WINDOW_KEY) {
      return {}
    }
    const existing = this.byKey.get(windowKey)?.ui
    const sanitized = parseWindowChromeUIState(initialUI)
    const next: WindowChromeUIState = {
      ...(sanitized ? cloneWindowChromeUIState(sanitized) : {}),
      ...(existing ? cloneWindowChromeUIState(existing) : {})
    }
    if (!persistedUIValuesEqual(existing, next)) {
      this.setUI(windowKey, next)
    }
    return cloneWindowChromeUIState(next)
  }

  /** Merge a per-window chrome patch for a secondary window; returns whether persisted state changed. */
  updateUI(
    windowKey: string,
    patch: WindowChromeUIState
  ): { readonly ui: WindowChromeUIState | undefined; readonly changed: boolean } {
    if (windowKey === MAIN_WINDOW_KEY) {
      return { ui: undefined, changed: false }
    }
    const existing = this.byKey.get(windowKey)?.ui
    const next = mergeWindowChromeUIState(existing, patch)
    const changed = !persistedUIValuesEqual(existing, next)
    if (changed) {
      this.setUI(windowKey, next)
    }
    return { ui: cloneWindowChromeUIState(next), changed }
  }

  applyRestoredSecondary(planned: PlannedSecondaryRestoreWindow): void {
    if (Object.hasOwn(planned, 'payload') || planned.parentWindowKey !== undefined) {
      this.setPayload(planned.windowKey, planned.payload, {
        parentWindowKey: planned.parentWindowKey
      })
    }
    if (planned.ui) {
      this.setUI(planned.windowKey, planned.ui)
    }
  }

  delete(windowKey: string): void {
    this.byKey.delete(windowKey)
  }

  clear(): void {
    this.byKey.clear()
  }
}

export function trackWindowState(
  trackedByWebContentsId: Map<number, TrackedWindowState>,
  options: {
    entry: AppWindowEntry
    seed?: PlannedSecondaryRestoreWindow
    saveDebounceMs: number
    isFrozen: () => boolean
    onPainted: (window: BrowserWindow) => void
    onChanged: () => void
  }
): boolean {
  if (
    !isTrackedWindowListEntry(options.entry) ||
    trackedByWebContentsId.has(options.entry.webContentsId)
  ) {
    return false
  }
  trackedByWebContentsId.set(
    options.entry.webContentsId,
    createTrackedWindowState({ ...options, entry: options.entry })
  )
  return true
}

export function untrackWindowState(
  trackedByWebContentsId: Map<number, TrackedWindowState>,
  metadata: WindowListMetadataStore,
  entry: AppWindowEntry
): boolean {
  const tracked = trackedByWebContentsId.get(entry.webContentsId)
  if (!tracked) {
    return false
  }
  tracked.clearBoundsTimer()
  tracked.disposeListeners()
  trackedByWebContentsId.delete(entry.webContentsId)
  if (!hasTrackedWindowKey(trackedByWebContentsId.values(), entry.windowKey)) {
    metadata.delete(entry.windowKey)
  }
  return true
}

export function clearTrackedBoundsTimers(trackedWindows: Iterable<TrackedWindowState>): void {
  for (const tracked of trackedWindows) {
    tracked.clearBoundsTimer()
  }
}

export function refreshTrackedLiveBounds(trackedWindows: Iterable<TrackedWindowState>): void {
  for (const tracked of trackedWindows) {
    tracked.refreshLiveBounds()
  }
}
