import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useWindowDimensions, View } from 'react-native'
import { Slot, usePathname } from 'expo-router'
import { captureSearchFocus } from '../src/platform/keyboard/search-return-focus'
import { useMobileSearchKey } from '../src/platform/keyboard/use-mobile-search-key'
import { useRouteHandoff } from '../src/navigation/route-handoff'
import { SafeAreaFrameContext, SafeAreaInsetsContext } from 'react-native-safe-area-context'
import { ZERO_SAFE_AREA_INSETS } from '../src/mobile-web-shell/bridge/page-geometry/bridge-safe-area-insets'
import { useHomePanes } from '../src/layout/use-home-panes.web'
import { SideRailProvider } from '../src/layout/side-rail'
import { SideSafeArea } from '../src/layout/side-safe-area'
import { isAppPagePathname } from '../src/mobile-web-shell/page-storage/page-storage-keys'
import { usePageBridgeClient } from '../src/transport/connection/client-context.web'
import { themedStyleSheet, useThemedStyles } from '../src/theme/themed-styles'
import { isOverlayPageRoute } from '../src/new-workspace/overlay-page-route'

// Provide shell insets below ExpoRoot (WebView CSS env insets are zero); pad only sides to avoid DefaultNavigator’s duplicate all-edge SafeAreaView.
export default function PageRootLayout() {
  const styles = useThemedStyles(stylesSheet)
  const client = usePageBridgeClient()
  const insets = useSyncExternalStore(
    client.onSafeAreaInsetsUpdate,
    () => client.getShellSession()?.safeAreaInsets ?? ZERO_SAFE_AREA_INSETS
  )
  const { width, height } = useWindowDimensions()
  const pathname = usePathname()
  const homePanes = useHomePanes()
  const transparent = isOverlayPageRoute(pathname)
  const router = useRouteHandoff()
  const returnFocus = useRef<ReturnType<typeof captureSearchFocus>>(null)
  useEffect(() => {
    const restore = () => {
      returnFocus.current?.()
      returnFocus.current = null
    }
    window.addEventListener('orca-search-return', restore)
    return () => window.removeEventListener('orca-search-return', restore)
  }, [])
  // Let terminal fields consume Ctrl+K first. Home focuses its own search in place.
  useMobileSearchKey(
    'k',
    pathname === '/' || transparent
      ? null
      : () => {
          returnFocus.current = captureSearchFocus(true)
          router.push('/?search=1')
        },
    false
  )
  const frame = useMemo(() => ({ x: 0, y: 0, width, height }), [width, height])
  return (
    <SafeAreaFrameContext.Provider value={frame}>
      <SafeAreaInsetsContext.Provider value={insets}>
        <View
          style={[
            styles.root,
            isAppPagePathname(pathname) && styles.appPage,
            transparent && styles.transparent
          ]}
        >
          <SideRailProvider>
            <SideSafeArea>{homePanes ? homePanes(<Slot />) : <Slot />}</SideSafeArea>
          </SideRailProvider>
        </View>
      </SafeAreaInsetsContext.Provider>
    </SafeAreaFrameContext.Provider>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  root: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  // Shows in the side strips, which the app's own screens leave to it.
  appPage: { backgroundColor: colors.groupedPage },
  transparent: {
    backgroundColor: 'transparent'
  }
}))
