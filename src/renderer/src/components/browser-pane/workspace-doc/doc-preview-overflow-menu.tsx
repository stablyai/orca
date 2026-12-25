import { Copy, ExternalLink, FileCode2, MoreHorizontal, RefreshCw, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { BrowserChromeOverflowMenuProps } from '../assemble-chrome/toolbar/browser-chrome-toolbar'

/** Preview grants have no browsing session or device emulation; expose document actions instead. */
export function DocPreviewOverflowMenu({
  previewId,
  onReload,
  onHardReload,
  onOpenSource,
  onOpenExternally,
  onCopyPath,
  onCopyRelativePath,
  overflow
}: {
  previewId: string
  onReload: () => void
  onHardReload: () => void
  onOpenSource: () => void
  onOpenExternally: () => void
  onCopyPath: () => void
  /** Why it lives here: the preview hides the editor's path header, which was the only way to copy it. */
  onCopyRelativePath: () => void
  overflow: BrowserChromeOverflowMenuProps
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={overflow.triggerRef}
          size="icon-xs"
          variant="muted-field-icon"
          aria-label={t(
            'auto.components.editor.HtmlDocPreview.previewMenuControl',
            'Preview options'
          )}
        >
          <MoreHorizontal className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        data-browser-page-menu-id={previewId}
        onCloseAutoFocus={overflow.onMenuCloseAutoFocus}
      >
        {overflow.navigationItems}
        {overflow.annotateToolItems}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onReload}>
          <RefreshCw className="size-3.5" />
          {t('auto.components.browser.pane.BrowserPane.0e080d820e', 'Reload')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onHardReload}>
          <RotateCcw className="size-3.5" />
          {t('auto.components.browser.pane.BrowserPane.a1f3c2e4b5', 'Hard Reload')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onOpenSource}>
          <FileCode2 className="size-3.5" />
          {t('auto.components.editor.HtmlDocPreview.openSourceControl', 'Open source file')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onOpenExternally}>
          <ExternalLink className="size-3.5" />
          {t(
            'auto.components.editor.HtmlDocPreview.openExternallyControl',
            'Open with default app'
          )}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onCopyPath}>
          <Copy className="size-3.5" />
          {t('auto.components.editor.HtmlDocPreview.copyDocumentPathControl', 'Copy file path')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onCopyRelativePath}>
          <Copy className="size-3.5" />
          {t(
            'auto.components.editor.HtmlDocPreview.copyDocumentRelativePathControl',
            'Copy relative path'
          )}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
