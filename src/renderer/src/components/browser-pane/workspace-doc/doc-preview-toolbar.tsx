import { useState } from 'react'
import { BrowserChromeToolbar } from '@/components/browser-pane/assemble-chrome/toolbar/browser-chrome-toolbar'
import { PreviewFullscreenButton } from '@/components/editor/panel/PreviewFullscreenButton'
import type { BrowserChromeElementTools } from '@/components/browser-pane/assemble-chrome/toolbar/browser-annotate-tool-button'
import { BrowserReloadControl } from '@/components/browser-pane/assemble-chrome/toolbar/browser-reload-control'
import { useTranslate } from '@/i18n/use-translate'
import { DocPreviewAddressEdit } from './doc-preview-address-edit'
import type { DocPreviewDocumentIdentity } from './doc-preview-document-identity'
import type { DocPreviewHistory } from './doc-preview-webview-history'
import { DocPreviewOverflowMenu } from './doc-preview-overflow-menu'

/** Use document identity until editing begins; committed addresses can convert the preview into a URL page. */
export function DocPreviewToolbar({
  identity,
  previewId,
  worktreeId,
  history,
  onReload,
  onHardReload,
  onCopyPath,
  onCopyRelativePath,
  onOpenSource,
  onOpenExternally,
  elementTools,
  markupActive,
  onToggleMarkup,
  markupDisabled,
  shareControl,
  isFullscreen = false,
  onToggleFullscreen
}: {
  identity: DocPreviewDocumentIdentity
  /** The browser page this preview is open in — what an address commit converts. */
  previewId: string
  worktreeId: string
  history: DocPreviewHistory
  onReload: () => void
  /** Drops the grant and mints a new one — the preview's equivalent of ignoring every cache. */
  onHardReload: () => void
  onCopyPath: () => void
  onCopyRelativePath: () => void
  onOpenSource: () => void
  onOpenExternally: () => void
  elementTools: BrowserChromeElementTools
  markupActive: boolean
  onToggleMarkup: () => void
  markupDisabled: boolean
  /** Absent for documents a share link can't render. */
  shareControl?: React.ReactNode
  isFullscreen?: boolean
  onToggleFullscreen?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [reloadMenuOpen, setReloadMenuOpen] = useState(false)
  const reloadLabel = t(
    'auto.components.editor.HtmlDocPreview.reloadPreviewControl',
    'Reload preview'
  )

  return (
    <BrowserChromeToolbar
      controls={{
        canGoBack: history.canGoBack,
        canGoForward: history.canGoForward,
        goBack: history.goBack,
        goForward: history.goForward,
        reload: onReload,
        // The custom address slot owns submission; the shared chrome callback is unreachable.
        navigate: () => {}
      }}
      addressSlot={
        <DocPreviewAddressEdit
          identity={identity}
          previewId={previewId}
          worktreeId={worktreeId}
          onReload={onReload}
        />
      }
      reloadLabel={reloadLabel}
      includeReloadInOverflow={false}
      reloadControl={
        <BrowserReloadControl
          browserPageId={previewId}
          menuOpen={reloadMenuOpen}
          onMenuOpenChange={setReloadMenuOpen}
          label={reloadLabel}
          showShortcutHint={false}
          reloadShortcut=""
          hardReloadShortcut=""
          onPrimary={onReload}
          onReload={onReload}
          onHardReload={onHardReload}
        />
      }
      elementTools={elementTools}
      markup={{
        active: markupActive,
        disabled: markupDisabled,
        onToggle: onToggleMarkup,
        // Reserve the once-per-install draw hint for browsing panes.
        canShowDiscoveryHint: false
      }}
      shareControl={shareControl}
      fullscreenControl={
        onToggleFullscreen ? (
          <PreviewFullscreenButton
            isFullscreen={isFullscreen}
            onToggle={onToggleFullscreen}
            dataTestAttr="doc-preview"
          />
        ) : null
      }
      overflowMenu={(overflow) => (
        <DocPreviewOverflowMenu
          previewId={previewId}
          onReload={onReload}
          onHardReload={onHardReload}
          onOpenSource={onOpenSource}
          onOpenExternally={onOpenExternally}
          onCopyPath={onCopyPath}
          onCopyRelativePath={onCopyRelativePath}
          overflow={overflow}
        />
      )}
    />
  )
}
