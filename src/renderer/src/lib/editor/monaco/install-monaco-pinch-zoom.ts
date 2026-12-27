import type * as Monaco from 'monaco-editor'
import { writeEditorFontZoomLevel } from '@/app-shell/chrome/editor-font-zoom-write'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store/index'
import {
  clampEditorFontZoomLevel,
  computeEditorFontSize,
  EDITOR_FONT_ZOOM_MAX,
  EDITOR_FONT_ZOOM_MIN
} from '#shared/editor/editor-font-zoom'
import { resolveEditorBaseFontSize } from '#shared/editor/editor-typography'
import { getPinchZoomFactor } from '../view-state/image-viewer-zoom'

const PINCH_IDLE_MS = 300

/** Trackpad pinch changes the editor font size. macOS only: elsewhere Ctrl+wheel already reaches the zoom command. */
export function installMonacoPinchZoom(monaco: typeof Monaco): void {
  if (getShortcutPlatform() !== 'darwin') {
    return
  }
  monaco.editor.onDidCreateEditor((editor) => {
    // The size the fingers ask for; the font follows in whole pixels.
    let pinchedSize = 0
    let pinchedLevel = 0
    let pinchedBaseFontSize = 0
    let lastPinchAt = -Infinity
    const onWheel = (event: WheelEvent): void => {
      // Pinch arrives as Ctrl+wheel.
      if (!event.ctrlKey) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const { editorFontZoomLevel, settings } = useAppStore.getState()
      const baseFontSize = resolveEditorBaseFontSize(settings)
      if (
        event.timeStamp - lastPinchAt > PINCH_IDLE_MS ||
        // The keyboard or settings changed the size meanwhile.
        pinchedLevel !== editorFontZoomLevel ||
        pinchedBaseFontSize !== baseFontSize
      ) {
        pinchedSize = computeEditorFontSize(baseFontSize, editorFontZoomLevel)
      }
      lastPinchAt = event.timeStamp
      // Clamped as it grows, so reversing at a limit responds at once.
      pinchedSize = Math.max(
        computeEditorFontSize(baseFontSize, EDITOR_FONT_ZOOM_MIN),
        Math.min(
          computeEditorFontSize(baseFontSize, EDITOR_FONT_ZOOM_MAX),
          pinchedSize * getPinchZoomFactor(event.deltaY, event.deltaMode)
        )
      )
      const level = clampEditorFontZoomLevel(Math.round(pinchedSize - baseFontSize))
      pinchedLevel = level
      pinchedBaseFontSize = baseFontSize
      if (level !== editorFontZoomLevel) {
        writeEditorFontZoomLevel(level)
      }
    }
    // Capture: Monaco scrolls on this event and stops it.
    const node = editor.getContainerDomNode()
    node.addEventListener('wheel', onWheel, { capture: true, passive: false })
    editor.onDidDispose(() => node.removeEventListener('wheel', onWheel, { capture: true }))
  })
}
