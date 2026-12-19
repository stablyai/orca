import { useLayoutEffect, useRef, useState } from 'react'
import { Image as ImageIcon } from 'lucide-react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type TerminalInlineImagePreviewDialog from './TerminalInlineImagePreviewDialog'
import type { TerminalMenuInlineImage } from './use-terminal-context-menu-trigger'

type Preview = {
  image: TerminalMenuInlineImage
  requestId: symbol
  activePaneId: number | null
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
  const pendingPreview = useRef<TerminalMenuInlineImage | null>(null)
  const requestedPreview = useRef<symbol | null>(null)
  useLayoutEffect(() => {
    if (!preview || preview.ready) {
      return
    }
    const { image, requestId } = preview
    let active = true
    const isRequested = (): boolean => active && requestedPreview.current === requestId
    const ownsPreview = (): boolean =>
      image.isCurrent() && image.getActivePaneId() === preview.activePaneId
    const finish = (next: Preview | null): boolean => {
      if (!isRequested()) {
        return false
      }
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
    void import('./TerminalInlineImagePreviewDialog')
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
      const preview = pendingPreview.current
      pendingPreview.current = null
      if (!allowOpen || !preview?.isCurrent() || !preview.readCanvas()) {
        return false
      }
      // A warm lazy chunk must not focus its dialog until the menu has released focus.
      const requestId = Symbol()
      requestedPreview.current = requestId
      setPreview({ image: preview, requestId, activePaneId: preview.getActivePaneId() })
      return true
    },
    menuItem: inlineImage ? (
      <DropdownMenuItem
        onSelect={() => {
          pendingPreview.current = inlineImage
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
