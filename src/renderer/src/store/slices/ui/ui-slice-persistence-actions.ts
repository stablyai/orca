import type { UISlice } from './ui-slice-contract'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createUiPersistenceActions(set: AppStoreSet, _get: AppStoreGet): Partial<UISlice> {
  return {
    persistedUIReady: false,
    persistedUIWriteBaseline: null,
    persistedUIWriteInFlightCounts: {},
    persistedUIWriteInFlightPanelWidths: {},
    notePersistedUIWriteStarted: (fields, panelWidths) =>
      set((s) => {
        const counts = { ...s.persistedUIWriteInFlightCounts }
        for (const field of fields) {
          counts[field] = (counts[field] ?? 0) + 1
        }
        const panels = { ...s.persistedUIWriteInFlightPanelWidths }
        for (const panel of panelWidths ?? []) {
          panels[panel] = (panels[panel] ?? 0) + 1
        }
        return {
          persistedUIWriteInFlightCounts: counts,
          persistedUIWriteInFlightPanelWidths: panels
        }
      }),
    persistedUIWriteBaselineGeneration: 0,
    notePersistedUIWriteSettled: (fields, flushed, options) =>
      set((s) => {
        const counts = { ...s.persistedUIWriteInFlightCounts }
        for (const field of fields) {
          const next = (counts[field] ?? 0) - 1
          if (next > 0) {
            counts[field] = next
          } else {
            delete counts[field]
          }
        }
        const panels = { ...s.persistedUIWriteInFlightPanelWidths }
        for (const panel of options?.panelWidths ?? []) {
          const next = (panels[panel] ?? 0) - 1
          if (next > 0) {
            panels[panel] = next
          } else {
            delete panels[panel]
          }
        }
        // Fold only with a matching baseline generation; hydration during the round trip supersedes sent values. Skipping stale/unguarded folds preserves the diff for a trailing flush.
        const foldable =
          flushed &&
          s.persistedUIWriteBaseline &&
          options !== undefined &&
          options.sentAtGeneration === s.persistedUIWriteBaselineGeneration
        return {
          persistedUIWriteInFlightCounts: counts,
          persistedUIWriteInFlightPanelWidths: panels,
          ...(foldable
            ? { persistedUIWriteBaseline: { ...s.persistedUIWriteBaseline!, ...flushed } }
            : {})
        }
      }),
    uiZoomLevel: 0,
    setUIZoomLevel: (level) => set({ uiZoomLevel: level }),
    editorFontZoomLevel: 0,
    setEditorFontZoomLevel: (level) => set({ editorFontZoomLevel: level }),
    nativeChatFontSize: null,
    setNativeChatFontSize: (size) => set({ nativeChatFontSize: size })
  }
}
