import { persistedUIValuesEqual } from '#shared/collections/persisted-ui-equality'
import {
  cloneWindowChromeUIState,
  mergeWindowChromeUIState,
  parseWindowChromeUIState,
  type WindowChromeUIState
} from '#shared/ui-chrome/window-chrome-ui-state'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type { PlannedSecondaryRestoreWindow, SecondaryAppWindowKind } from './window-list-types'

export type WindowListMetadata = {
  payload?: unknown
  hasPayload: boolean
  parentWindowKey?: string
  kind?: SecondaryAppWindowKind
  ui?: WindowChromeUIState
}

export type WindowListUIStore = {
  get(windowKey: string): WindowChromeUIState | undefined
  getPayload?(windowKey: string): unknown
  seed(windowKey: string, initialUI: WindowChromeUIState): WindowChromeUIState
  update(windowKey: string, patch: WindowChromeUIState): WindowChromeUIState | undefined
  clear(windowKey: string): void
  onChanged(listener: (windowKey: string) => void): () => void
}

/** Per-window payload, nesting parent, and secondary chrome UI state tracked beside live bounds. */
export class WindowListMetadataStore implements WindowListUIStore {
  // Transfer origins live only until settlement or window teardown, never in window-list.json.
  private readonly botFolderOrigins = new Map<
    string,
    NonNullable<WindowChromeUIState['botFolderOrigins']>
  >()
  private readonly byKey = new Map<string, WindowListMetadata>()
  private readonly uiListeners = new Set<(windowKey: string) => void>()

  constructor(private readonly onUIMutated?: (windowKey: string) => void) {}

  asReadonlyMap(): ReadonlyMap<string, WindowListMetadata> {
    return this.byKey
  }

  setPayload(
    windowKey: string,
    payload: unknown,
    options?: { parentWindowKey?: string; kind?: SecondaryAppWindowKind }
  ): void {
    const existing = this.byKey.get(windowKey)
    const parentWindowKey =
      options && Object.hasOwn(options, 'parentWindowKey')
        ? options.parentWindowKey
        : existing?.parentWindowKey
    const kind =
      payload === undefined
        ? undefined
        : options && Object.hasOwn(options, 'kind')
          ? options.kind
          : existing?.kind
    this.byKey.set(windowKey, {
      payload,
      hasPayload: payload !== undefined,
      ...(parentWindowKey !== undefined ? { parentWindowKey } : {}),
      ...(kind !== undefined ? { kind } : {}),
      ...(existing?.ui ? { ui: existing.ui } : {})
    })
    // Observe claim updates (e.g. status-bar polling) without triggering onUIMutated writes.
    this.notifyChanged(windowKey)
  }

  getPayload(windowKey: string): unknown {
    return this.byKey.get(windowKey)?.payload
  }

  get(windowKey: string): WindowChromeUIState | undefined {
    const ui = this.byKey.get(windowKey)?.ui
    const origins = this.botFolderOrigins.get(windowKey)
    return ui
      ? { ...cloneWindowChromeUIState(ui), ...(origins && { botFolderOrigins: origins }) }
      : undefined
  }

  seed(windowKey: string, initialUI: WindowChromeUIState): WindowChromeUIState {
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
      this.notifyChanged(windowKey)
      this.onUIMutated?.(windowKey)
    }
    // Reloading a renderer keeps its in-flight origins outside the persisted window list.
    return this.get(windowKey) ?? {}
  }

  update(windowKey: string, patch: WindowChromeUIState): WindowChromeUIState | undefined {
    if (windowKey === MAIN_WINDOW_KEY) {
      return undefined
    }
    const existing = this.byKey.get(windowKey)?.ui
    if (patch.botFolderOrigins) {
      if (patch.botFolderOrigins.length) {
        this.botFolderOrigins.set(windowKey, patch.botFolderOrigins)
      } else {
        this.botFolderOrigins.delete(windowKey)
      }
    }
    const next = mergeWindowChromeUIState(existing, patch)
    if (!persistedUIValuesEqual(existing, next)) {
      this.setUI(windowKey, next)
      this.notifyChanged(windowKey)
      this.onUIMutated?.(windowKey)
    }
    return cloneWindowChromeUIState(next)
  }

  clear(windowKey: string): void {
    this.botFolderOrigins.delete(windowKey)
    const existing = this.byKey.get(windowKey)
    if (!existing?.ui) {
      return
    }
    if (!existing.hasPayload && existing.parentWindowKey === undefined) {
      this.byKey.delete(windowKey)
    } else {
      this.byKey.set(windowKey, {
        payload: existing.payload,
        hasPayload: existing.hasPayload,
        ...(existing.parentWindowKey !== undefined
          ? { parentWindowKey: existing.parentWindowKey }
          : {}),
        ...(existing.kind !== undefined ? { kind: existing.kind } : {})
      })
    }
    this.notifyChanged(windowKey)
    this.onUIMutated?.(windowKey)
  }

  onChanged(listener: (windowKey: string) => void): () => void {
    this.uiListeners.add(listener)
    return () => {
      this.uiListeners.delete(listener)
    }
  }

  applyRestoredSecondary(planned: PlannedSecondaryRestoreWindow): void {
    if (Object.hasOwn(planned, 'payload') || planned.parentWindowKey !== undefined) {
      this.setPayload(planned.windowKey, planned.payload, {
        parentWindowKey: planned.parentWindowKey,
        kind: planned.kind
      })
    }
    if (planned.ui) {
      this.setUI(planned.windowKey, planned.ui)
    }
  }

  delete(windowKey: string): void {
    this.botFolderOrigins.delete(windowKey)
    const hadPayload = this.byKey.get(windowKey)?.hasPayload === true
    this.byKey.delete(windowKey)
    if (hadPayload) {
      this.notifyChanged(windowKey)
    }
  }

  clearAll(): void {
    this.botFolderOrigins.clear()
    this.byKey.clear()
    this.uiListeners.clear()
  }

  private setUI(windowKey: string, ui: WindowChromeUIState | undefined): void {
    const existing = this.byKey.get(windowKey)
    const nextUI = ui && Object.keys(ui).length > 0 ? cloneWindowChromeUIState(ui) : undefined
    this.byKey.set(windowKey, {
      payload: existing?.payload,
      hasPayload: existing?.hasPayload ?? false,
      ...(existing?.parentWindowKey !== undefined
        ? { parentWindowKey: existing.parentWindowKey }
        : {}),
      ...(existing?.kind !== undefined ? { kind: existing.kind } : {}),
      ...(nextUI ? { ui: nextUI } : {})
    })
  }

  private notifyChanged(windowKey: string): void {
    for (const listener of this.uiListeners) {
      try {
        listener(windowKey)
      } catch (error) {
        console.warn('[window-list] window UI change listener failed:', error)
      }
    }
  }
}
