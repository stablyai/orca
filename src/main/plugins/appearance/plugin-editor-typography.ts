import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import {
  resolvePluginEditorTypography,
  type PluginEditorTypography
} from '#shared/plugins/workers/plugin-host-api-editor-typography'
import type { PluginService } from '../plugin-service'

/** What `editor.readTypography` reads: this Orca's own profile, never a remote host's. */
export type PluginEditorTypographySource = {
  /** `webContentsId`: the window whose view asks; absent for workers, which follow the main window. */
  read(webContentsId?: number): PluginEditorTypography
}

/** Windows that keep their own editor zoom, by WebContents id; any other uses the main window's. */
export type PluginEditorWindowZooms = {
  read(): ReadonlyMap<number | undefined, number>
  onChanged(listener: () => void): () => void
}

type EditorTypographyStore = {
  getSettings(): GlobalSettings
  getUI(): Pick<PersistedUIState, 'editorFontZoomLevel'>
  onSettingsChanged(
    listener: (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void
  ): () => void
  onUIChanged(listener: (ui: Pick<PersistedUIState, 'editorFontZoomLevel'>) => void): () => void
}

type PluginEvents = Pick<PluginService, 'emitEvent' | 'wantsEvent' | 'panelBridge'>

export function createPluginEditorTypographySource(
  store: Pick<EditorTypographyStore, 'getSettings' | 'getUI'>,
  windows?: PluginEditorWindowZooms
): PluginEditorTypographySource {
  return {
    read: (webContentsId) =>
      resolvePluginEditorTypography(
        store.getSettings(),
        windows?.read().get(webContentsId) ?? store.getUI().editorFontZoomLevel
      )
  }
}

/**
 * `editor.typography.changed`: after a settings write or an editor zoom, emit when what the file
 * editor resolves differs from before, to that window's views. Why track it while nobody listens: a
 * listener that joins must hear the next real change, and must not hear one from before it read.
 */
export function watchPluginEditorTypography(input: {
  store: EditorTypographyStore
  windows?: PluginEditorWindowZooms
  /** Null until the plugin service exists. */
  events: () => PluginEvents | null
}): () => void {
  const { store, windows } = input
  let zoom = store.getUI().editorFontZoomLevel
  const last = new Map<number | undefined, string>()
  // Why guarded: these run inside settings and startup paths that must never fail for a plugin event.
  const resolve = (windowZoom: number) => {
    try {
      const typography = resolvePluginEditorTypography(store.getSettings(), windowZoom)
      return { typography, signature: JSON.stringify(typography) }
    } catch (error) {
      console.warn('[plugins] failed to resolve editor typography:', error)
      return null
    }
  }
  const check = (windowZoom: number, window?: number): void => {
    const next = resolve(windowZoom)
    if (!next || next.signature === last.get(window)) {
      return
    }
    last.set(window, next.signature)
    const events = input.events()
    if (!events?.wantsEvent('editor.typography.changed')) {
      return
    }
    if (window === undefined) {
      const ownZooms = windows?.read()
      events.emitEvent('editor.typography.changed', next.typography, (id) => !ownZooms?.has(id))
    } else {
      events.panelBridge.publishEvent('editor.typography.changed', next.typography, {
        inWindow: (id) => id === window
      })
    }
  }
  const checkWindows = (): void => windows?.read().forEach(check)
  // Why read live, not from the listener: silent settings writes must not leave the payload stale.
  const checkAll = (): void => {
    check(store.getUI().editorFontZoomLevel)
    checkWindows()
  }
  checkAll()
  const stopSettings = store.onSettingsChanged(checkAll)
  const stopWindows = windows?.onChanged(checkWindows)
  // Why compare the zoom first: UI writes (sidebar widths, focus) are frequent and rarely zoom.
  const stopUI = store.onUIChanged((ui) => {
    if (Object.is(ui.editorFontZoomLevel, zoom)) {
      return
    }
    zoom = ui.editorFontZoomLevel
    check(zoom)
  })
  return () => {
    stopSettings()
    stopUI()
    stopWindows?.()
  }
}
