import { useRef, useState } from 'react'
import { View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  OrcaProxiedBrowser,
  orcaProxiedBrowserView,
  type OrcaProxiedBrowserViewHandle,
  type ProxiedBrowserNavigationState
} from '../../modules/orca-proxied-browser/src'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useKeyboardOcclusion } from '../platform/keyboard/keyboard-occlusion'
import type { MobileLocalBrowserNetwork } from '../storage/preferences'
import { useThemedStyles } from '../theme/themed-styles'
import type { MobileBrowserViewMode } from './screencast/browser-screencast-request-parameters'
import {
  displayBrowserUrl,
  isPhoneDrawableBrowserUrl,
  normalizeBrowserUrl
} from './pane-view/browser-url'
import { resolveMobileBrowserAddressSync } from './pane-view/mobile-browser-address-sync'
import { mobileBrowserPaneStylesSheet } from './pane-view/mobile-browser-pane-styles'
import { MobileBrowserBottomBar } from './pane-view/MobileBrowserBottomBar'
import { useMobileBrowserPageMenu } from './pane-view/use-mobile-browser-page-menu'
import {
  mobileBrowserDrawingMenu,
  type MobileBrowserFullScreenToggle
} from './mobile-browser-drawing-menu'

type Props = {
  network: MobileLocalBrowserNetwork
  // Unused on the phone's network.
  proxyKey: string
  storeId: string
  initialUrl: string
  // Desktop or mobile site layout, as in the streamed browser.
  viewMode: MobileBrowserViewMode
  onViewModeChange: (mode: MobileBrowserViewMode) => void
  // Full screen is a separate view; this button opens or leaves it.
  fullScreen: MobileBrowserFullScreenToggle | null
  // Switch this tab back to frames streamed from the host's browser, at this page when given.
  onStreamFromHost: (url?: string) => void
  onNetworkChange: (network: MobileLocalBrowserNetwork) => void
  onUrlChange: (url: string) => void
  onToast: (message: string, durationMs?: number) => void
  // The session's own inset and keyboard lift inline; full screen reads the screen's.
  bottomInset?: number
  keyboardLift?: number
}

// Resolved once: binaries without the module never render this pane (canRenderBrowserLocally).
const ProxiedBrowserView = OrcaProxiedBrowser ? orcaProxiedBrowserView() : null

const IDLE_STATE: ProxiedBrowserNavigationState = {
  url: '',
  title: '',
  loading: true,
  canGoBack: false,
  canGoForward: false,
  progress: 0
}

/** Draws the page in a web view on this phone, connecting through the host or on the phone's own network,
 *  under the streamed tab's bottom bar. */
export function MobileLocalBrowserPane({
  network,
  proxyKey,
  storeId,
  initialUrl,
  viewMode,
  onViewModeChange,
  fullScreen,
  onStreamFromHost,
  onNetworkChange,
  onUrlChange,
  onToast,
  bottomInset,
  keyboardLift
}: Props): React.JSX.Element {
  const t = useMobileTranslation()
  const styles = useThemedStyles(mobileBrowserPaneStylesSheet)
  const safeArea = useSafeAreaInsets()
  const occlusion = useKeyboardOcclusion()
  const viewRef = useRef<OrcaProxiedBrowserViewHandle>(null)
  // The view's first page; entered addresses load through its handle, so a repeat of an earlier one still loads.
  const [url] = useState(initialUrl)
  const [navigation, setNavigation] = useState(IDLE_STATE)
  const [addressValue, setAddressValue] = useState(displayBrowserUrl(initialUrl))
  const [addressFocused, setAddressFocused] = useState(false)
  const currentUrl = navigation.url || url
  // As in the streamed pane: leaving the address field, edited or cancelled, shows the page's address again.
  const [addressSyncState, setAddressSyncState] = useState({ focused: false, url: currentUrl })
  const addressSync = resolveMobileBrowserAddressSync(addressSyncState, {
    focused: addressFocused,
    url: currentUrl
  })
  if (addressSync.nextState !== addressSyncState) {
    setAddressSyncState(addressSync.nextState)
    if (addressSync.shouldSyncValue) {
      setAddressValue(displayBrowserUrl(currentUrl))
    }
  }
  const menuGroups = useMobileBrowserPageMenu({
    url: currentUrl,
    canGoForward: navigation.canGoForward,
    controlsDisabled: false,
    browserViewMode: viewMode,
    selectBrowserViewMode: onViewModeChange,
    goForward: () => void viewRef.current?.goForward(),
    proceedUnsafe: null,
    onToast,
    drawing: mobileBrowserDrawingMenu(t, network, {
      onDrawingChange: (next) => (next === 'stream' ? onStreamFromHost() : onNetworkChange(next)),
      fullScreen
    })
  })

  const navigateToAddress = (): void => {
    const next = normalizeBrowserUrl(addressValue)
    if (!next) {
      return
    }
    setAddressFocused(false)
    // Host files and custom schemes are the host's to open; the web view refuses them so the phone never opens its own.
    if (!isPhoneDrawableBrowserUrl(next)) {
      onStreamFromHost(next)
      return
    }
    void viewRef.current?.load(next)
  }

  return (
    <View style={styles.root}>
      <View style={styles.viewport}>
        {ProxiedBrowserView && (
          <ProxiedBrowserView
            ref={viewRef}
            style={styles.viewport}
            proxyKey={proxyKey}
            storeId={storeId}
            url={url}
            direct={network === 'phone'}
            desktopSite={viewMode === 'web'}
            onLocalDestination={(event) => onStreamFromHost(event.nativeEvent.url)}
            onNavigationState={(event) => {
              const next = event.nativeEvent
              setNavigation(next)
              if (next.url) {
                onUrlChange(next.url)
              }
              if (next.error) {
                onToast(
                  t('browser.localPane.loadFailed', 'Page did not load: {{error}}', {
                    error: next.error
                  })
                )
              }
            }}
          />
        )}
      </View>
      <MobileBrowserBottomBar
        bare={false}
        url={currentUrl}
        canGoBack={navigation.canGoBack}
        loading={navigation.loading}
        loadFailed={navigation.error !== undefined}
        bottomInset={bottomInset ?? safeArea.bottom}
        keyboardLift={keyboardLift ?? Math.max(0, occlusion)}
        controlsDisabled={false}
        addressValue={addressValue}
        addressFocused={addressFocused}
        setAddressValue={setAddressValue}
        setAddressFocused={setAddressFocused}
        focusWhenReady={false}
        navigateToAddress={navigateToAddress}
        showStop={navigation.loading}
        stopPage={() => void viewRef.current?.stopLoading()}
        reloadPage={() => void viewRef.current?.reload()}
        goBack={() => void viewRef.current?.goBack()}
        menuGroups={menuGroups}
      />
    </View>
  )
}
