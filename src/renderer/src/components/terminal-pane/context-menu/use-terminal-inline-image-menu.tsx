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
  Dialog?: typeof TerminalInlineImagePreviewDialog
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
  const requestedPreview = useRef<Preview | null>(null)
  useLayoutEffect(() => {
    if (!preview || preview.Dialog) {
      return
    }
    const { image } = preview
    let active = true
    const isRequested = (): boolean => active && requestedPreview.current === preview
    // An optional preview must never ask the workbench to reload or restart.
    void import('./TerminalInlineImagePreviewDialog')
      .then(
        ({ default: Dialog }) => {
          if (isRequested()) {
            const next = image.isCurrent() ? { image, Dialog } : null
            setPreview((current) => (current === preview ? next : current))
          }
        },
        () => {
          if (!isRequested()) {
            return
          }
          setPreview((current) => (current === preview ? null : current))
          if (image.isCurrent()) {
            toast.error(
              translate(
                'components.terminalPane.inlineImagePreview.unavailable',
                'Image preview unavailable'
              )
            )
            image.restoreFocus()
          }
        }
      )
      .catch(() => {
        if (isRequested()) {
          setPreview((current) => (current === preview ? null : current))
        }
      })
    return () => {
      active = false
    }
  }, [preview])
  const Dialog = preview?.Dialog
  return {
    hasPendingPreview: () => pendingPreview.current !== null,
    openAfterMenuClose: (allowOpen) => {
      const preview = pendingPreview.current
      pendingPreview.current = null
      if (!allowOpen || !preview?.isCurrent()) {
        return false
      }
      // A warm lazy chunk must not focus its dialog until the menu has released focus.
      const request = { image: preview }
      requestedPreview.current = request
      setPreview(request)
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
      preview && Dialog ? (
        <Dialog
          canvas={preview.image.canvas}
          onRestoreFocus={preview.image.restoreFocus}
          onClose={() => setPreview((current) => (current === preview ? null : current))}
        />
      ) : null
  }
}
