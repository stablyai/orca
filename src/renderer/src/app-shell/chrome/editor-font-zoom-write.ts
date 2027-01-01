import { dispatchZoomLevelChanged } from '@/app-shell/chrome/zoom-events'
import { useAppStore } from '@/store/index'
import { computeEditorFontSize } from '#shared/editor/editor-font-zoom'
import { resolveEditorBaseFontSize } from '#shared/editor/editor-typography'

/** Applies and saves an editor zoom level, and shows its percent. */
export function writeEditorFontZoomLevel(level: number): void {
  const { setEditorFontZoomLevel, settings } = useAppStore.getState()
  setEditorFontZoomLevel(level)
  void window.api.ui.set({ editorFontZoomLevel: level })

  // Why: mirror the editor's base font + clamping so the overlay percent matches the rendered size.
  const baseFontSize = resolveEditorBaseFontSize(settings)
  const actual = computeEditorFontSize(baseFontSize, level)
  dispatchZoomLevelChanged('editor', Math.round((actual / baseFontSize) * 100))
}
