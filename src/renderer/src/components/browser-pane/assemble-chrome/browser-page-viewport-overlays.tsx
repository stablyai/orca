import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import {
  useCallback,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction
} from 'react'
import {
  BrowserPageFeedbackBadge,
  type BrowserPageFeedbackBadgeHandle
} from './feedback/browser-page-feedback-badge'
import { BrowserLinkStatusBubble } from './feedback/browser-link-status-bubble'
import { useBrowserAgentCursor } from '../agent-cursor/use-browser-agent-cursor'
import type {
  BrowserCertificateFailure,
  BrowserLoadError,
  BrowserPage as BrowserPageState
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { BROWSER_GUEST_RECOVERY_ERROR_CODE } from '../host-guest/recovery/browser-page-guest-recovery'
import { BrowserLoadFailureOverlay } from '../navigate/browser-load-failure-overlay'
import {
  useSshRoutedPagePortForwards,
  useSshWorkspaceBrowserLoadFailureRoute
} from './profile-routing/use-ssh-workspace-browser-route'
import { openSshRoutedUrlInSystemBrowser } from '@/lib/workspace-ports/forwarded-url-system-browser-open'
import type { BrowserLoadFailureAutoRetry } from '../navigate/browser-load-failure-auto-retry'
import BrowserFind from './find/BrowserFind'
import { BrowserNewTabPage } from '../new-tab/BrowserNewTabPage'
import { BrowserGuestAnnotateOverlays } from '../annotate/browser-guest-annotate-overlays'
import { BrowserPasswordFillDropdown } from '../passwords/BrowserPasswordFillDropdown'
import type { MarkupModeController } from '../annotate/capture/useMarkupMode'
import type { GrabModeHook } from '../annotate/grab/useGrabMode'
import type { BrowserOverlayViewport } from '../describe-page/browser-annotation-geometry'
import { retryBrowserTabLoad } from '../describe-page/browser-page-url-display'
import type { BrowserTabPageState } from '../describe-page/browser-page-types'
import type { useBrowserPageAnnotationSend } from '../annotate/delivery/use-browser-page-annotation-send'
import type { useBrowserPageGrabAnnotations } from '../annotate/grab/use-browser-page-grab-annotations'
import type { BrowserAnnotateToolSwitch } from '../annotate/palette/use-browser-annotate-tool-switch'

export function BrowserPageViewportOverlays({
  markup,
  isActive,
  feedbackBadgeRef,
  findOpen,
  setFindOpen,
  webviewRef,
  showFailureOverlay,
  browserTab,
  failureExternalUrl,
  onUpdatePageStateRef,
  retryGuestRecoveryRef,
  navigateToUrl,
  certificateFailure,
  sshRouted,
  autoRetry,
  isBlankTab,
  containerRef,
  markupPortalContainer,
  markupControlsContainer,
  browserOverlayViewport,
  worktreeId,
  importProfileId,
  grab,
  annotationSend,
  grabAnnotations,
  toolSwitch,
  canPickElements
}: {
  markup: MarkupModeController
  isActive: boolean
  feedbackBadgeRef: RefObject<BrowserPageFeedbackBadgeHandle | null>
  findOpen: boolean
  setFindOpen: Dispatch<SetStateAction<boolean>>
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
  showFailureOverlay: boolean
  browserTab: BrowserPageState
  failureExternalUrl: string | null
  onUpdatePageStateRef: MutableRefObject<(tabId: string, updates: BrowserTabPageState) => void>
  retryGuestRecoveryRef: MutableRefObject<() => void>
  navigateToUrl: (url: string) => void
  certificateFailure: BrowserCertificateFailure | null
  sshRouted: boolean
  autoRetry: Omit<BrowserLoadFailureAutoRetry, 'loading'>
  isBlankTab: boolean
  containerRef: RefObject<HTMLDivElement | null>
  markupPortalContainer: HTMLDivElement | null
  markupControlsContainer: HTMLDivElement | null
  browserOverlayViewport: BrowserOverlayViewport
  worktreeId: string
  importProfileId: string | null
  grab: GrabModeHook
  annotationSend: ReturnType<typeof useBrowserPageAnnotationSend>
  grabAnnotations: ReturnType<typeof useBrowserPageGrabAnnotations>
  toolSwitch: BrowserAnnotateToolSwitch
  canPickElements: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const getAgentCursorHost = useCallback(() => containerRef.current, [containerRef])
  useBrowserAgentCursor(browserTab.id, webviewRef, getAgentCursorHost, isActive)
  return (
    <>
      <BrowserGuestAnnotateOverlays
        markup={markup}
        grab={grab}
        annotationSend={annotationSend}
        grabAnnotations={grabAnnotations}
        markupPortalContainer={markupPortalContainer}
        markupControlsContainer={markupControlsContainer}
        containerRef={containerRef}
        guestSurfaceRef={webviewRef}
        browserOverlayViewport={browserOverlayViewport}
        worktreeId={worktreeId}
        currentUrl={browserTab.url}
        toolSwitch={toolSwitch}
        canPickElements={canPickElements}
        toolsUnavailableReason={
          browserTab.loadError
            ? t('browser.annotatePalette.pageDidNotLoad', "Page didn't load")
            : undefined
        }
        showPaletteKeyHints
        isActive={isActive}
      />
      <BrowserPageFeedbackBadge ref={feedbackBadgeRef} />
      <BrowserPasswordFillDropdown
        isActive={isActive}
        browserPageId={browserTab.id}
        containerRef={containerRef}
        webviewRef={webviewRef}
      />
      <BrowserFind
        browserPageId={browserTab.id}
        isOpen={findOpen}
        onClose={() => setFindOpen(false)}
        webviewRef={webviewRef}
      />
      <BrowserLinkStatusBubble browserPageId={browserTab.id} />
      {showFailureOverlay && browserTab.loadError ? (
        <BrowserPageLoadFailure
          browserTab={browserTab}
          loadError={browserTab.loadError}
          failureExternalUrl={failureExternalUrl}
          certificateFailure={certificateFailure}
          sshRouted={sshRouted}
          worktreeId={worktreeId}
          autoRetry={autoRetry}
          onRetry={() => {
            const webview = webviewRef.current
            if (!webview) {
              return
            }
            onUpdatePageStateRef.current(browserTab.id, { loading: true })
            if (browserTab.loadError?.code === BROWSER_GUEST_RECOVERY_ERROR_CODE) {
              retryGuestRecoveryRef.current()
              return
            }
            retryBrowserTabLoad(webview, browserTab, onUpdatePageStateRef.current)
          }}
        />
      ) : null}
      {isBlankTab ? (
        <BrowserNewTabPage
          worktreeId={worktreeId}
          onOpenUrl={navigateToUrl}
          importProfileId={importProfileId}
        />
      ) : null}
    </>
  )
}

/** Mounted only while the page shows a failure, so its SSH-route reads cost nothing otherwise. */
function BrowserPageLoadFailure({
  browserTab,
  loadError,
  failureExternalUrl,
  certificateFailure,
  sshRouted,
  worktreeId,
  autoRetry,
  onRetry
}: {
  browserTab: BrowserPageState
  loadError: BrowserLoadError
  failureExternalUrl: string | null
  certificateFailure: BrowserCertificateFailure | null
  sshRouted: boolean
  worktreeId: string
  autoRetry: Omit<BrowserLoadFailureAutoRetry, 'loading'>
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const ssh = useSshWorkspaceBrowserLoadFailureRoute(worktreeId)
  const sshPortForwards = useSshRoutedPagePortForwards(worktreeId, sshRouted)
  const canOpenTemporaryProfile =
    !sshRouted &&
    (loadError.cause === 'keychain_locked' ||
      loadError.cause === 'unsupported_format' ||
      loadError.cause === 'snapshot_io' ||
      loadError.cause === 'cookies_incomplete')
  const openTemporaryProfile = useCallback(() => {
    const label = t('browser.guestRecovery.temporaryProfileLabel', 'Temporary')
    void window.api.browser
      .sessionCreateProfile({ scope: 'isolated', label, temporary: true })
      .then((profile) => {
        if (profile) {
          appStoreActions.switchBrowserTabProfile(
            browserTab.workspaceId,
            profile.id,
            profile.partition
          )
        }
      })
  }, [browserTab.workspaceId, t])
  return (
    <BrowserLoadFailureOverlay
      loadError={loadError}
      externalUrl={failureExternalUrl}
      onRetry={onRetry}
      onOpenExternal={(url) =>
        sshRouted
          ? openSshRoutedUrlInSystemBrowser(url, sshPortForwards)
          : void window.api.shell.openUrl(url)
      }
      certificateFailure={certificateFailure}
      sshRoutedHint={sshRouted}
      onRecheckSshRoute={sshRouted ? ssh.recheck : null}
      onOpenTemporaryProfile={canOpenTemporaryProfile ? openTemporaryProfile : null}
      route={sshRouted ? ssh.route : { routed: false }}
      autoRetry={{ ...autoRetry, loading: browserTab.loading }}
      expectedBrowserPageId={browserTab.id}
      onProceedCertificate={(challengeId) =>
        window.api.browser.proceedCertificate({ browserPageId: browserTab.id, challengeId })
      }
    />
  )
}
