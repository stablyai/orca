import type React from 'react'
import { Copy, RotateCcw, Scan, ZoomIn, ZoomOut } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { formatOptionalPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import type { PanZoomSize } from '../../../../../shared/document-preview/pan-zoom-view'
import { IMAGE_VIEWER_ZOOM_STEP } from '../viewer-viewport/image-viewer-zoom'
import type { PanZoomViewport } from '../viewer-viewport/use-pan-zoom-viewport'
import { copyImageAsPng } from './image-png-copy'

/** Right-click menu for a shown image: copy it, plus the viewer's zoom controls when it has them. */
export function ImageContextMenu({
  src,
  mimeType,
  label,
  size,
  panZoom,
  children
}: {
  src: string
  mimeType: string
  /** Accessible name for the focusable trigger element. */
  label: string
  /** Null until the image loads. */
  size: PanZoomSize | null
  panZoom?: PanZoomViewport
  /** A DOM element, so the trigger can attach its ref and handlers. */
  children: React.ReactElement
}): React.JSX.Element {
  const t = useTranslate()
  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) {
      return
    }
    event.preventDefault()
    const rect = event.currentTarget.getBoundingClientRect()
    event.currentTarget.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: Math.round(rect.left + rect.width / 2),
        clientY: Math.round(rect.top + rect.height / 2)
      })
    )
  }
  return (
    <ContextMenu
      onOpenChange={() => {
        // Opening (long-press) or dismissing by clicking the canvas must not also zoom on release.
        panZoom?.cancelGesture()
      }}
    >
      <ContextMenuTrigger asChild tabIndex={0} aria-label={label} onKeyDown={handleTriggerKeyDown}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          disabled={!size}
          onSelect={() => size && void copyImageAsPng(src, size, { mimeType })}
        >
          <Copy className="size-3.5" />
          {t('auto.components.editor.ImageViewer.copyImage', 'Copy image')}
        </ContextMenuItem>
        {panZoom ? <ImageZoomMenuItems panZoom={panZoom} hasSize={size !== null} /> : null}
      </ContextMenuContent>
    </ContextMenu>
  )
}

function ImageZoomMenuItems({
  panZoom,
  hasSize
}: {
  panZoom: PanZoomViewport
  hasSize: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const keybindings = useAppStateValue((s) => s.keybindings)
  // Primary chords only, so aliases like Numpad + do not crowd the menu.
  const zoomInShortcut = formatOptionalPrimaryShortcutLabel('zoom.in', keybindings)
  const zoomOutShortcut = formatOptionalPrimaryShortcutLabel('zoom.out', keybindings)
  // The viewer maps zoom reset to fit (see useViewerZoomCommands).
  const fitShortcut = formatOptionalPrimaryShortcutLabel('zoom.reset', keybindings)
  return (
    <>
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={!panZoom.canZoomIn}
        onSelect={() => panZoom.zoomBy(IMAGE_VIEWER_ZOOM_STEP)}
      >
        <ZoomIn className="size-3.5" />
        {t('auto.components.editor.ImageViewer.3c9217f5a6', 'Zoom in')}
        {zoomInShortcut ? <ContextMenuShortcut>{zoomInShortcut}</ContextMenuShortcut> : null}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!panZoom.canZoomOut}
        onSelect={() => panZoom.zoomBy(1 / IMAGE_VIEWER_ZOOM_STEP)}
      >
        <ZoomOut className="size-3.5" />
        {t('auto.components.editor.ImageViewer.be27304574', 'Zoom out')}
        {zoomOutShortcut ? <ContextMenuShortcut>{zoomOutShortcut}</ContextMenuShortcut> : null}
      </ContextMenuItem>
      <ContextMenuItem disabled={panZoom.isFitted} onSelect={panZoom.fit}>
        <RotateCcw className="size-3.5" />
        {t('auto.components.editor.ImageViewer.fitToView', 'Fit to view')}
        {fitShortcut ? <ContextMenuShortcut>{fitShortcut}</ContextMenuShortcut> : null}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!hasSize || Math.round(panZoom.scale * 100) === 100}
        onSelect={panZoom.showActualSize}
      >
        <Scan className="size-3.5" />
        {t('auto.components.editor.ImageViewer.actualSize', 'Actual size')}
      </ContextMenuItem>
    </>
  )
}
