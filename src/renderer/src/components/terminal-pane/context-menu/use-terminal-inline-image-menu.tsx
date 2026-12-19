import { useLayoutEffect, useRef, useState } from 'react'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import { Image as ImageIcon } from 'lucide-react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type TerminalInlineImagePreviewDialog from './TerminalInlineImagePreviewDialog'
import type { TerminalMenuInlineImage } from './use-terminal-context-menu-trigger'

function loadPreviewDialog(): Promise<{ default: typeof TerminalInlineImagePreviewDialog }> {
  return import('./TerminalInlineImagePreviewDialog')
}

type Selection = {
  image: TerminalMenuInlineImage
  activePaneId: number | null
  release: () => void
}
type Preview = Selection & {
  requestId: symbol
  focusOwner: Element | null
  ready?: {
    Dialog: typeof TerminalInlineImagePreviewDialog
    canvas: HTMLCanvasElement
  }
}

export function useTerminalInlineImageMenu(
  inlineImage: TerminalMenuInlineImage | null | undefined
): {
  menuItem: React.JSX.Element | null
  dialog: React.JSX.Element | null
  hasPendingPreview: () => boolean
  openAfterMenuClose: (allowOpen: boolean) => boolean
} {
  const t = useTranslate()
  const [preview, setPreview] = useState<Preview | null>(null)
  const pendingPreview = useRef<Selection | null>(null)
  const requestedPreview = useRef<Preview | null>(null)
  useLayoutEffect(() => {
    const releaseRequests = (): void => {
      pendingPreview.current?.release()
      pendingPreview.current = null
      requestedPreview.current?.release()
      requestedPreview.current = null
    }
    const cancelLoadingPreview = (): void => {
      releaseRequests()
      setPreview((current) => (current?.ready ? current : null))
    }
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, cancelLoadingPreview)
    return () => {
      window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, cancelLoadingPreview)
      releaseRequests()
    }
  }, [])
  useLayoutEffect(() => {
    if (!preview || preview.ready) {
      return
    }
    const { image, requestId } = preview
    let active = true
    const isRequested = (): boolean => active && requestedPreview.current === preview
    const ownsPreview = (): boolean => {
      const focus = document.activeElement
      return (
        image.isCurrent() &&
        image.getActivePaneId() === preview.activePaneId &&
        (focus === preview.focusOwner || focus === null || focus === document.body)
      )
    }
    const finish = (next: Preview | null): boolean => {
      if (!isRequested()) {
        return false
      }
      preview.release()
      requestedPreview.current = null
      setPreview((current) => (current?.requestId === requestId ? next : current))
      return true
    }
    const unavailable = (): void => {
      toast.error(
        translate(
          'components.terminalPane.inlineImagePreview.unavailable',
          'Image preview unavailable'
        )
      )
      image.restoreFocus()
    }
    // An optional preview must never ask the workbench to reload or restart.
    void loadPreviewDialog()
      .then(
        ({ default: Dialog }) => {
          if (!isRequested()) {
            return
          }
          const ownsPane = ownsPreview()
          const canvas = ownsPane ? image.readCanvas() : null
          if (
            finish(canvas ? { ...preview, ready: { Dialog, canvas } } : null) &&
            !canvas &&
            ownsPane
          ) {
            unavailable()
          }
        },
        () => {
          if (finish(null) && ownsPreview()) {
            unavailable()
          }
        }
      )
      .catch(() => finish(null))
    return () => {
      active = false
    }
  }, [preview])
  const ready = preview?.ready
  return {
    hasPendingPreview: () => pendingPreview.current !== null,
    openAfterMenuClose: (allowOpen) => {
      const selection = pendingPreview.current
      pendingPreview.current = null
      if (allowOpen && selection && selection.image.getActivePaneId() !== selection.activePaneId) {
        selection.release()
        // The new pane owns focus; don't fall back to restoring the old terminal.
        return true
      }
      if (
        !allowOpen ||
        !selection ||
        !selection.image.isCurrent() ||
        !selection.image.hasCanvas()
      ) {
        selection?.release()
        return false
      }
      // A warm lazy chunk must not focus its dialog until the menu has released focus.
      requestedPreview.current?.release()
      const request = {
        ...selection,
        requestId: Symbol(),
        focusOwner: document.activeElement
      }
      requestedPreview.current = request
      setPreview(request)
      return true
    },
    menuItem: inlineImage ? (
      <DropdownMenuItem
        onSelect={() => {
          pendingPreview.current?.release()
          pendingPreview.current = {
            image: inlineImage,
            activePaneId: inlineImage.getActivePaneId(),
            release: inlineImage.retain()
          }
        }}
      >
        <ImageIcon />
        {t(
          'auto.components.terminal.pane.TerminalContextMenu.previewInlineImage',
          'Preview inline image'
        )}
      </DropdownMenuItem>
    ) : null,
    dialog:
      preview && ready ? (
        <ready.Dialog
          canvas={ready.canvas}
          onRestoreFocus={preview.image.restoreFocus}
          onClose={() => setPreview((current) => (current === preview ? null : current))}
        />
      ) : null
  }
}
