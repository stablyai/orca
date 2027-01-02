import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import { getDefaultSettings, getDefaultUIState } from '#shared/orca-profiles/constants'
import type { Store } from '../persistence/loading-store/store'

/** Writes main's native code asks the core to make. */
export type CoreWriteRequest =
  | { kind: 'ui'; updates: Partial<PersistedUIState> }
  /** Best effort: saves what is pending and swallows failures. */
  | { kind: 'flush-pending' }

/** Main's native code reads settings and UI state through this, never through the Store. */
export type NativeSettingsProjection = {
  getSettings(): Readonly<GlobalSettings>
  getUI(): Readonly<PersistedUIState>
  getReleaseChannelOverride?(): PersistedUIState['releaseChannelOverride']
  getPendingUpdateNudgeId(): string | null
  onSettingsChanged(
    listener: (
      updates: Readonly<Partial<GlobalSettings>>,
      settings: Readonly<GlobalSettings>
    ) => void
  ): () => void
  onUIChanged(listener: (ui: Readonly<PersistedUIState>) => void): () => void
  /** A UI write is visible to `getUI()` when this returns; the promise reports acceptance, not durability. */
  requestCoreWrite(request: CoreWriteRequest): Promise<void>
}

/** Backed by the in-process Store, so reads and accepted writes stay synchronous as before. */
export function createStoreNativeSettingsProjection(store: Store): NativeSettingsProjection {
  return {
    getSettings: () => store.getSettings(),
    getUI: () => store.getUI(),
    getReleaseChannelOverride: () => store.getReleaseChannelOverride(),
    // Raw: `getUI()` normalizes every per-worktree map.
    getPendingUpdateNudgeId: () => store.getRawUI().pendingUpdateNudgeId || null,
    onSettingsChanged: (listener) => store.onSettingsChanged(listener),
    onUIChanged: (listener) => store.onUIChanged(listener),
    requestCoreWrite: (request) => {
      switch (request.kind) {
        case 'ui':
          store.updateUI(request.updates)
          return Promise.resolve()
        case 'flush-pending':
          return store.flushPendingAsync()
      }
    }
  }
}

export type DetachedNativeSettingsProjection = NativeSettingsProjection & {
  applySettings(next: Readonly<GlobalSettings>): void
  applyUi(next: Readonly<PersistedUIState>, skipKeys?: ReadonlySet<keyof PersistedUIState>): void
  setCoreWriteHandler(handler: ((request: CoreWriteRequest) => Promise<void>) | null): void
}

/** Store-free shell defaults used by main when the backend utility process owns the Store. */
export function createDetachedNativeSettingsProjection(
  homeDir: string
): DetachedNativeSettingsProjection {
  let settings: Readonly<GlobalSettings> = getDefaultSettings(homeDir)
  let ui = getDefaultUIState()
  let coreWriteHandler: ((request: CoreWriteRequest) => Promise<void>) | null = null
  const settingsListeners = new Set<
    (updates: Readonly<Partial<GlobalSettings>>, current: Readonly<GlobalSettings>) => void
  >()
  const uiListeners = new Set<(current: Readonly<PersistedUIState>) => void>()
  const notifyUi = (): void => {
    for (const listener of uiListeners) {
      listener(ui)
    }
  }
  return {
    getSettings: () => settings,
    applySettings: (next: Readonly<GlobalSettings>): void => {
      const prev = settings
      settings = next
      const updates: Partial<GlobalSettings> = {}
      const prevRecord: Record<string, unknown> = prev
      const nextRecord: Record<string, unknown> = next
      const updatesRecord: Record<string, unknown> = updates
      for (const key of new Set([...Object.keys(prevRecord), ...Object.keys(nextRecord)])) {
        if (!Object.is(prevRecord[key], nextRecord[key])) {
          updatesRecord[key] = nextRecord[key]
        }
      }
      if (Object.keys(updatesRecord).length === 0) {
        return
      }
      for (const listener of settingsListeners) {
        listener(updates, settings)
      }
    },
    applyUi: (next, skipKeys): void => {
      const merged: PersistedUIState = { ...next }
      const dst: Record<string, unknown> = merged
      const src: Record<string, unknown> = ui
      for (const key of skipKeys ?? []) {
        if (key in src) {
          dst[key] = src[key]
        } else {
          delete dst[key]
        }
      }
      ui = merged
      notifyUi()
    },
    setCoreWriteHandler: (handler) => {
      coreWriteHandler = handler
    },
    getUI: () => ui,
    getReleaseChannelOverride: () => ui.releaseChannelOverride,
    getPendingUpdateNudgeId: () => ui.pendingUpdateNudgeId || null,
    onSettingsChanged: (listener) => {
      settingsListeners.add(listener)
      return () => settingsListeners.delete(listener)
    },
    onUIChanged: (listener) => {
      uiListeners.add(listener)
      return () => uiListeners.delete(listener)
    },
    requestCoreWrite: (request) => {
      if (request.kind === 'ui') {
        ui = { ...ui, ...request.updates }
        notifyUi()
      }
      return coreWriteHandler ? coreWriteHandler(request) : Promise.resolve()
    }
  }
}
