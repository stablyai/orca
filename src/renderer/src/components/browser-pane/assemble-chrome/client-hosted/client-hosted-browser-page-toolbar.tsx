import { requestBrowserFocus } from '@/lib/browser/navigation/browser-focus'
import type { RefObject } from 'react'
import { useLocalBrowserPageSiteDisplaySource } from '../toolbar/browser-page-site-display-source'
import { applyBrowserViewportPreset } from '../viewport/browser-viewport-preset-apply'
import type {
  BrowserPage,
  BrowserViewportPresetId
} from '#shared/browser/workspaces/browser-workspace-types'
import { issueBrowserGuestNavigation } from '@/lib/browser/guest/browser-guest-metadata-cache'
import type { useBrowserPageReloadActions } from '../../navigate/use-browser-page-reload-actions'
import { toDisplayUrl } from '../../describe-page/browser-page-url-display'
import { isBlankBrowserUrl } from '@/lib/browser/palette/browser-palette-search'
import { useServerPageOpenExternalResolver } from '../../describe-page/use-server-page-open-external'
import { convertBrowserPageToWorkspaceDoc } from '@/lib/browser/documents/file-preview-page-conversion'
import BrowserAddressBar from '../address-bar/BrowserAddressBar'
import type { BrowserAddressBarEditSessionBinding } from '../address-bar/use-browser-address-bar-edit-session'
import {
  BrowserOpenExternalButton,
  BrowserPageStateChips
} from '../address-bar/browser-address-chips'
import { BrowserPasswordSaveButton } from '../../passwords/BrowserPasswordSaveButton'
import { RemoteRuntimeEgressIndicator } from '../feedback/browser-egress-indicator'
import { BrowserPagePasskeyBanner } from '../feedback/BrowserPasskeyRequestBanner'
import { BrowserPageSignInImportBanner } from '../feedback/BrowserPageSignInImportBanner'
import { BrowserChromeToolbar } from '../toolbar/browser-chrome-toolbar'
import { BrowserReloadControl } from '../toolbar/browser-reload-control'
import { BrowserToolbarMenu } from '../toolbar/BrowserToolbarMenu'
import { BrowserPageDeviceMoveItem } from '../../navigate/device-move/browser-page-device-move-item'
import { useServerBrowserPageProfileId } from '../profile-routing/use-server-browser-page-profile-id'
import {
  BrowserExtensionToolbar,
  BrowserExtensionsMenuSub
} from '../extensions/browser-extension-toolbar'
import { useBrowserExtensionToolbar } from '../extensions/use-browser-extension-toolbar'
import type {
  BrowserChromeElementTools,
  BrowserChromeMarkupTool,
  BrowserChromeNoteActions
} from '../toolbar/browser-annotate-tool-button'

/** The local page toolbar over a desktop-hosted page of a remote workspace, minus what its route session can't run. */
export function ClientHostedBrowserPageToolbar({
  browserTab,
  workspaceId,
  worktreeId,
  runtimeEnvironmentId,
  isActive,
  loading,
  webviewRef,
  reload,
  addressBarValue,
  setAddressBarValue,
  addressBarEditSession,
  addressBarInputRef,
  dismissAddressBarSuggestionsRef,
  navigateToUrl,
  annotateTools,
  onOpenFind
}: {
  browserTab: BrowserPage
  workspaceId: string
  worktreeId: string
  runtimeEnvironmentId: string
  isActive: boolean
  loading: boolean
  webviewRef: RefObject<Electron.WebviewTag | null>
  reload: ReturnType<typeof useBrowserPageReloadActions>
  addressBarValue: string
  setAddressBarValue: (value: string) => void
  addressBarEditSession: BrowserAddressBarEditSessionBinding
  addressBarInputRef: RefObject<HTMLInputElement | null>
  dismissAddressBarSuggestionsRef: RefObject<(() => void) | null>
  navigateToUrl: (url: string) => boolean
  annotateTools: {
    elementTools: BrowserChromeElementTools
    markup: BrowserChromeMarkupTool
    notes: BrowserChromeNoteActions
  }
  onOpenFind: () => void
}): React.JSX.Element {
  const browserPageId = browserTab.id
  const siteDisplaySource = useLocalBrowserPageSiteDisplaySource(browserPageId)
  const applyViewportPreset = (nextId: BrowserViewportPresetId | null): void =>
    applyBrowserViewportPreset(browserPageId, nextId)
  const viewportPresetId = browserTab.viewportPresetId ?? null
  const resolveOpenExternal = useServerPageOpenExternalResolver(runtimeEnvironmentId, worktreeId)
  const onOpenExternal = resolveOpenExternal(browserTab.url)
  const browserProfileId = useServerBrowserPageProfileId(browserPageId)
  // The page runs this desktop's extensions when its server profile is Default; main decides.
  const extensionToolbar = useBrowserExtensionToolbar(
    browserPageId,
    isActive,
    `${browserTab.url}\n${loading}`
  )
  return (
    <div
      className="relative z-10 isolate"
      data-contextual-tour-target="client-hosted-browser-controls"
    >
      <BrowserChromeToolbar
        showTourAnchors
        controls={{
          canGoBack: browserTab.canGoBack,
          canGoForward: browserTab.canGoForward,
          goBack: () =>
            issueBrowserGuestNavigation(webviewRef.current, (webview) => webview.goBack()),
          goForward: () =>
            issueBrowserGuestNavigation(webviewRef.current, (webview) => webview.goForward()),
          reload: () => reload.runReloadTrigger('button'),
          navigate: navigateToUrl,
          webviewRef,
          focusPage: () => requestBrowserFocus({ pageId: browserPageId, target: 'webview' })
        }}
        addressSlot={
          <BrowserAddressBar
            pageId={browserPageId}
            value={addressBarValue}
            onChange={setAddressBarValue}
            onSubmit={() => navigateToUrl(addressBarValue)}
            onNavigate={navigateToUrl}
            onOpenWorkspaceDoc={(docLocation) =>
              convertBrowserPageToWorkspaceDoc(browserPageId, docLocation)
            }
            inputRef={addressBarInputRef}
            dismissSuggestionsRef={dismissAddressBarSuggestionsRef}
            editSession={addressBarEditSession}
            leadingIcon={
              <RemoteRuntimeEgressIndicator
                runtimeEnvironmentId={runtimeEnvironmentId}
                presentation="client-hosted"
              />
            }
            trailing={
              <>
                <BrowserPasswordSaveButton browserPageId={browserPageId} isActive={isActive} />
                <BrowserPageStateChips
                  browserPageId={browserPageId}
                  siteDisplaySource={siteDisplaySource}
                  url={toDisplayUrl(browserTab.url)}
                  viewportPresetId={viewportPresetId}
                  onApplyViewportPreset={applyViewportPreset}
                  isActive={isActive}
                />
                {onOpenExternal ? <BrowserOpenExternalButton onOpen={onOpenExternal} /> : null}
              </>
            }
            loading={loading}
            navigationPending={browserTab.loading}
            loadFailed={browserTab.loadError !== null}
          />
        }
        reloadLabel={reload.reloadButtonLabel}
        reloadShowsStop={reload.reloadButtonLabelKind === 'stop'}
        reloadControl={
          <BrowserReloadControl
            menuOpen={reload.reloadMenuOpen}
            onMenuOpenChange={reload.setReloadMenuOpen}
            label={reload.reloadButtonLabel}
            showStop={reload.reloadButtonLabelKind === 'stop'}
            showShortcutHint={reload.reloadButtonLabelKind === 'reload'}
            reloadShortcut={reload.reloadShortcut}
            hardReloadShortcut={reload.hardReloadShortcut}
            onPrimary={() => reload.runReloadTrigger('button')}
            onReload={() => reload.runReloadTrigger('reload')}
            onHardReload={() => reload.runReloadTrigger('hard-reload')}
          />
        }
        extensionActions={
          extensionToolbar &&
          ((compact, menuTriggerRef) => (
            <BrowserExtensionToolbar
              browserPageId={browserPageId}
              state={extensionToolbar}
              compact={compact}
              fallbackAnchorRef={menuTriggerRef}
            />
          ))
        }
        {...annotateTools}
        overflowMenu={(overflow) => (
          <BrowserToolbarMenu
            currentProfileId={browserProfileId}
            workspaceId={workspaceId}
            worktreeId={worktreeId}
            browserPageId={browserPageId}
            viewportPresetId={viewportPresetId}
            onApplyViewportPreset={applyViewportPreset}
            siteDisplaySource={siteDisplaySource}
            isActive={isActive}
            isBlankTab={isBlankBrowserUrl(browserTab.url)}
            pageActions={{
              onFind: onOpenFind,
              onHardReload: () => reload.runReloadTrigger('hard-reload'),
              onOpenDevTools: () => void window.api.browser.openDevTools({ browserPageId }),
              onOpenExternal,
              deviceMoveItem: (
                <BrowserPageDeviceMoveItem
                  target={{
                    browserPageId,
                    worktreeId,
                    environmentId: runtimeEnvironmentId,
                    url: browserTab.url,
                    destination: 'server'
                  }}
                />
              )
            }}
            extensionsSub={
              extensionToolbar ? (
                <BrowserExtensionsMenuSub
                  browserPageId={browserPageId}
                  state={extensionToolbar}
                  anchorRef={overflow.triggerRef}
                  deferUntilClose={overflow.deferUntilClose}
                />
              ) : null
            }
            clientHostEnvironmentId={runtimeEnvironmentId}
            overflow={overflow}
          />
        )}
      />
      <BrowserPagePasskeyBanner
        browserPageId={browserPageId}
        pageUrl={browserTab.url}
        resolveOpenExternal={resolveOpenExternal}
      />
      <BrowserPageSignInImportBanner
        browserPageId={browserPageId}
        worktreeId={worktreeId}
        profileId={browserProfileId}
        clientHostEnvironmentId={runtimeEnvironmentId}
        onReloadPage={() => reload.reloadWebviewOrRecoverGuest(false)}
      />
    </div>
  )
}
