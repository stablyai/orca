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
  isBlankBrowserUrl,
  isPhoneDrawableBrowserUrl,
  normalizeBrowserUrl
} from './pane-view/browser-url'
import { mobileBrowserPaneStylesSheet } from './pane-view/mobile-browser-pane-styles'
import { MobileBrowserBottomBar } from './pane-view/MobileBrowserBottomBar'
import { useMobileBrowserPageMenu } from './pane-view/use-mobile-browser-page-menu'
import { useNewBrowserTabAddressFocus } from './pane-view/new-browser-tab-address-focus'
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
  // A blank tab made from + focuses its address once, here or in the streamed pane.
  browserPageId?: string | null
  // Desktop or mobile site layout, as in the streamed browser.
  viewMode: MobileBrowserViewMode
  onViewModeChange: (mode: MobileBrowserViewMode) => void
  // Full screen is a separate view; this button opens or leaves it.
  fullScreen: MobileBrowserFullScreenToggle | null
  // Switch this tab back to frames streamed from the host's browser.
  onStreamFromHost: () => void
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
  browserPageId,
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
  const addressFocus = useNewBrowserTabAddressFocus(browserPageId)
  const menuGroups = useMobileBrowserPageMenu({
    url: navigation.url || url,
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

  // The submit event includes the final edit even before React renders it.
  const navigateToAddress = (address: string): void => {
    const next = normalizeBrowserUrl(address)
    if (!next) {
      return
    }
    if (!isPhoneDrawableBrowserUrl(next)) {
      onToast(t('browser.localPane.hostOnly', 'This page opens only when streamed from the host'))
      return
    }
    setAddressFocused(false)
    // A remount before native navigation reports it must reopen the typed address.
    onUrlChange(next)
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
            // The view loads only web pages, so the host's blank data: address opens as about:blank.
            url={isBlankBrowserUrl(url) ? 'about:blank' : url}
            direct={network === 'phone'}
            desktopSite={viewMode === 'web'}
            onNavigationState={(event) => {
              const next = event.nativeEvent
              setNavigation(next)
              if (next.url) {
                onUrlChange(next.url)
                if (!addressFocused) {
                  setAddressValue(displayBrowserUrl(next.url))
                }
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
        url={navigation.url || url}
        canGoBack={navigation.canGoBack}
        loading={navigation.loading}
        loadFailed={navigation.error !== undefined}
        bottomInset={bottomInset ?? safeArea.bottom}
        keyboardLift={keyboardLift ?? Math.max(0, occlusion)}
        controlsDisabled={false}
        addressValue={addressValue}
        addressFocused={addressFocused}
        setAddressValue={setAddressValue}
        setAddressFocused={(focused) => {
          setAddressFocused(focused)
          if (focused) {
            addressFocus.done()
          }
        }}
        focusWhenReady={addressFocus.pending}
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
