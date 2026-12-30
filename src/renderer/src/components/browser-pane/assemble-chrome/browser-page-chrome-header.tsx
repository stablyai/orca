import type { MutableRefObject, RefObject } from 'react'
import { CollapsePresence } from '@/components/ui/collapse'
import type { BrowserPage as BrowserPageState } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { BrowserChromeShortcutScope } from '../describe-page/browser-page-types'
import type { ShareableBrowserArtifactFile } from '../describe-page/browser-artifact-upload'
import type { GrabModeHook } from '../annotate/grab/useGrabMode'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { BrowserPageToolbar } from './browser-page-toolbar'
import { BrowserPageDownloadList } from '../navigate/browser-page-download-list'
import { BrowserPageChromeBanners } from './feedback/browser-page-chrome-banners'
import type { useBrowserPageReloadActions } from '../navigate/use-browser-page-reload-actions'
import type { BrowserResourceNotice } from '../navigate/use-browser-page-resource-notices'
import type { useBrowserPageNavigationDownloads } from '../navigate/use-browser-page-navigation-downloads'
import type { useBrowserPageGrabAnnotations } from '../annotate/grab/use-browser-page-grab-annotations'
import type { useBrowserPageAnnotationSend } from '../annotate/delivery/use-browser-page-annotation-send'
import type {
  BrowserChromeElementTools,
  BrowserChromeNoteActions
} from './toolbar/browser-annotate-tool-button'

export function BrowserPageChromeHeader({
  chromeHeaderRef,
  browserTab,
  workspaceId,
  worktreeId,
  sessionProfileId,
  isActive,
  chromeShortcutScope,
  findOpen,
  webviewRef,
  addressBarInputRef,
  dismissAddressBarSuggestionsRef,
  reload,
  nav,
  grab,
  grabAnnotations,
  annotationSend,
  elementTools,
  notes,
  onOpenFind,
  markupIsActive,
  markupStart,
  markupCancel,
  shareableArtifactFile,
  currentBrowserUrl,
  liveBrowserUrl,
  resolveOpenExternal,
  isBlankTab,
  resourceNotice,
  setResourceNotice
}: {
  chromeHeaderRef: RefObject<HTMLDivElement | null>
  browserTab: BrowserPageState
  workspaceId: string
  worktreeId: string
  sessionProfileId: string | null
  isActive: boolean
  chromeShortcutScope?: BrowserChromeShortcutScope
  findOpen?: boolean
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
  addressBarInputRef: MutableRefObject<HTMLInputElement | null>
  dismissAddressBarSuggestionsRef: MutableRefObject<(() => void) | null>
  reload: ReturnType<typeof useBrowserPageReloadActions>
  nav: ReturnType<typeof useBrowserPageNavigationDownloads>
  grab: GrabModeHook
  grabAnnotations: ReturnType<typeof useBrowserPageGrabAnnotations>
  annotationSend: ReturnType<typeof useBrowserPageAnnotationSend>
  elementTools: BrowserChromeElementTools
  notes: BrowserChromeNoteActions
  onOpenFind: () => void
  markupIsActive: boolean
  markupStart: () => Promise<void>
  markupCancel: () => void
  shareableArtifactFile: ShareableBrowserArtifactFile | null
  currentBrowserUrl: string
  liveBrowserUrl: string
  resolveOpenExternal: (url: string) => (() => void) | null
  isBlankTab: boolean
  resourceNotice: BrowserResourceNotice | null
  setResourceNotice: (notice: string | BrowserResourceNotice | null) => void
}): React.JSX.Element {
  const { visibleDownloads } = nav

  return (
    <div ref={chromeHeaderRef} className="pointer-events-auto shrink-0">
      <BrowserPageToolbar
        browserPageId={browserTab.id}
        workspaceId={workspaceId}
        worktreeId={worktreeId}
        sessionProfileId={sessionProfileId}
        viewportPresetId={browserTab.viewportPresetId ?? null}
        isActive={isActive}
        chromeShortcutScope={chromeShortcutScope}
        findOpen={findOpen}
        canGoBack={browserTab.canGoBack}
        canGoForward={browserTab.canGoForward}
        convertedFrom={browserTab.convertedFrom ?? null}
        convertedTo={browserTab.convertedTo ?? null}
        loading={browserTab.loading}
        loadFailed={browserTab.loadError !== null}
        webviewRef={webviewRef}
        reloadMenuOpen={reload.reloadMenuOpen}
        setReloadMenuOpen={reload.setReloadMenuOpen}
        reloadButtonLabel={reload.reloadButtonLabel}
        reloadButtonLabelKind={reload.reloadButtonLabelKind}
        reloadShortcut={reload.reloadShortcut}
        hardReloadShortcut={reload.hardReloadShortcut}
        runReloadTrigger={reload.runReloadTrigger}
        addressBarValue={nav.addressBarValue}
        setAddressBarValue={nav.setAddressBarValue}
        submitAddressBar={nav.submitAddressBar}
        navigateToUrl={nav.navigateToUrl}
        addressBarInputRef={addressBarInputRef}
        dismissAddressBarSuggestionsRef={dismissAddressBarSuggestionsRef}
        elementTools={elementTools}
        grabIdle={grab.state === 'idle'}
        isBlankTab={isBlankTab}
        markupIsActive={markupIsActive}
        markupStart={markupStart}
        markupCancel={markupCancel}
        notes={notes}
        onOpenFind={onOpenFind}
        shareableArtifactFile={shareableArtifactFile}
        currentBrowserUrl={currentBrowserUrl}
        onOpenExternal={resolveOpenExternal(liveBrowserUrl)}
      />
      <RecoverableRenderErrorBoundary
        boundaryId="browser.downloads"
        surface="overlay"
        compact
        resetKey={browserTab.id}
      >
        <CollapsePresence value={visibleDownloads.length > 0 ? visibleDownloads : null}>
          {(downloads) => (
            <BrowserPageDownloadList
              visibleDownloads={downloads}
              onOpenDownloadedFile={nav.handleOpenDownloadedFile}
              onShowDownloadedFile={nav.handleShowDownloadedFile}
              onDismissDownload={nav.dismissBrowserDownload}
            />
          )}
        </CollapsePresence>
      </RecoverableRenderErrorBoundary>
      <RecoverableRenderErrorBoundary
        boundaryId="browser.banners"
        surface="overlay"
        compact
        resetKey={browserTab.id}
      >
        <BrowserPageChromeBanners
          browserPageId={browserTab.id}
          pageUrl={liveBrowserUrl}
          resolveOpenExternal={resolveOpenExternal}
          showGrabBanner={false}
          resourceNotice={resourceNotice}
          setResourceNotice={setResourceNotice}
          onReloadPage={() => reload.reloadWebviewOrRecoverGuest(false)}
          signInImport={{
            profileId: sessionProfileId,
            onImported: ({ site, browserLabel, summary }) =>
              setResourceNotice({
                kind: 'cookies-imported',
                count: summary.importedCookies,
                fromSignIn: { site, browserLabel }
              })
          }}
          tools={{ grab, grabAnnotations, annotationSend }}
          worktreeId={worktreeId}
        />
      </RecoverableRenderErrorBoundary>
    </div>
  )
}
