import { botFolderFoldKey } from '#shared/bots/folders/bot-folder-mirror'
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
  private readonly previews = new Map<
    string,
    {
      botFolderOrigins?: WindowChromeUIState['botFolderOrigins']
      savedBotFolderFolds: NonNullable<WindowChromeUIState['savedBotFolderFolds']>
    }
  >()
  private readonly byKey = new Map<string, WindowListMetadata>()
  private readonly uiListeners = new Set<(windowKey: string) => void>()

  constructor(private readonly onUIMutated?: (windowKey: string) => void) {}

  asReadonlyMap(): ReadonlyMap<string, WindowListMetadata> {
    if (!this.previews.size) {
      return this.byKey
    }
    // A renderer reload keeps previews. A process restart has no pending writer to settle them.
    const durable = new Map(this.byKey)
    for (const [key, { savedBotFolderFolds }] of this.previews) {
      const entry = durable.get(key)
      if (!entry?.ui) {
        continue
      }
      const groups = new Set(entry.ui.collapsedGroups)
      for (const [id, folded] of savedBotFolderFolds) {
        if (folded) {
          groups.add(botFolderFoldKey(id))
        } else {
          groups.delete(botFolderFoldKey(id))
        }
      }
      durable.set(key, { ...entry, ui: { ...entry.ui, collapsedGroups: [...groups] } })
    }
    return durable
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
    return ui ? { ...cloneWindowChromeUIState(ui), ...this.previews.get(windowKey) } : undefined
  }

  seed(windowKey: string, initialUI: WindowChromeUIState): WindowChromeUIState {
    if (windowKey === MAIN_WINDOW_KEY) {
      return {}
    }
    const existing = this.byKey.get(windowKey)?.ui
    const sanitized = parseWindowChromeUIState(initialUI)
    if (!existing?.collapsedGroups && initialUI.savedBotFolderFolds?.length) {
      this.previews.set(windowKey, { savedBotFolderFolds: initialUI.savedBotFolderFolds })
    }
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
    const previous = this.previews.get(windowKey)
    if (patch.botFolderOrigins) {
      if (patch.botFolderOrigins.length) {
        const saved = new Map(previous?.savedBotFolderFolds)
        for (const [id, folded] of patch.savedBotFolderFolds ?? []) {
          saved.set(id, folded)
        }
        const groups = new Set(existing?.collapsedGroups)
        this.previews.set(windowKey, {
          botFolderOrigins: patch.botFolderOrigins,
          savedBotFolderFolds: patch.botFolderOrigins.map(
            ([id]) => [id, saved.get(id) ?? groups.has(botFolderFoldKey(id))] as const
          )
        })
      } else {
        this.previews.delete(windowKey)
      }
    }
    const next = mergeWindowChromeUIState(existing, patch)
    if (
      !persistedUIValuesEqual(existing, next) ||
      !persistedUIValuesEqual(previous, this.previews.get(windowKey))
    ) {
      this.setUI(windowKey, next)
      this.notifyChanged(windowKey)
      this.onUIMutated?.(windowKey)
    }
    return cloneWindowChromeUIState(next)
  }

  clear(windowKey: string): void {
    this.previews.delete(windowKey)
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
    this.previews.delete(windowKey)
    const hadPayload = this.byKey.get(windowKey)?.hasPayload === true
    this.byKey.delete(windowKey)
    if (hadPayload) {
      this.notifyChanged(windowKey)
    }
  }

  clearAll(): void {
    this.previews.clear()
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
