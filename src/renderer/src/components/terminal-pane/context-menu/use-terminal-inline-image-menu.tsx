import { Suspense, useState } from 'react'
import { Image as ImageIcon } from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'

const TerminalInlineImagePreviewDialog = lazyWithRetry(
  () => import('./TerminalInlineImagePreviewDialog')
)

export function useTerminalInlineImageMenu(inlineImage: HTMLCanvasElement | null | undefined): {
  menuItem: React.JSX.Element | null
  dialog: React.JSX.Element | null
} {
  const t = useTranslate()
  const [previewImage, setPreviewImage] = useState<HTMLCanvasElement | null>(null)
  return {
    menuItem: inlineImage ? (
      <DropdownMenuItem onSelect={() => setPreviewImage(inlineImage)}>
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
          canvas={previewImage}
          onClose={() => setPreviewImage(null)}
        />
      </Suspense>
    ) : null
  }
}
