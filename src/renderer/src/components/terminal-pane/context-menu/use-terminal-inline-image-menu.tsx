import { Suspense, useRef, useState } from 'react'
import { Image as ImageIcon } from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { TerminalMenuInlineImage } from './use-terminal-context-menu-trigger'

const TerminalInlineImagePreviewDialog = lazyWithRetry(
  () => import('./TerminalInlineImagePreviewDialog')
)

export function useTerminalInlineImageMenu(
  inlineImage: TerminalMenuInlineImage | null | undefined
): {
  menuItem: React.JSX.Element | null
  dialog: React.JSX.Element | null
  hasPendingPreview: () => boolean
  openAfterMenuClose: (allowOpen: boolean) => boolean
} {
  const t = useTranslate()
  const [previewImage, setPreviewImage] = useState<TerminalMenuInlineImage | null>(null)
  const pendingPreview = useRef<TerminalMenuInlineImage | null>(null)
  return {
    hasPendingPreview: () => pendingPreview.current !== null,
    openAfterMenuClose: (allowOpen) => {
      const preview = pendingPreview.current
      pendingPreview.current = null
      if (!allowOpen || !preview) {
        return false
      }
      // A warm lazy chunk must not focus its dialog until the menu has released focus.
      setPreviewImage(preview)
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
    dialog: previewImage ? (
      <Suspense fallback={null}>
        <TerminalInlineImagePreviewDialog
          canvas={previewImage.canvas}
          onRestoreFocus={previewImage.restoreFocus}
          onClose={() => setPreviewImage(null)}
        />
      </Suspense>
    ) : null
  }
}
