import { lazy, Suspense, useMemo, useSyncExternalStore } from 'react'
import { useWindowDimensions, View } from 'react-native'
import { Slot, usePathname } from 'expo-router'
import { SafeAreaFrameContext, SafeAreaInsetsContext } from 'react-native-safe-area-context'
import { ZERO_SAFE_AREA_INSETS } from '../src/mobile-web-shell/bridge/page-geometry/bridge-safe-area-insets'
import { useHomePanes } from '../src/layout/use-home-panes.web'
import { SideRailProvider } from '../src/layout/side-rail'
import { SideSafeArea } from '../src/layout/side-safe-area'
import { isAppPagePathname } from '../src/mobile-web-shell/page-storage/page-storage-keys'
import { usePageBridgeClient } from '../src/transport/connection/client-context.web'
import { themedStyleSheet, useThemedStyles } from '../src/theme/themed-styles'
import { isOverlayPageRoute } from '../src/new-workspace/overlay-page-route'

const HomePanes = lazy(async () => ({ default: (await import('./index.web')).HomePanes }))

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
  const panes = useHomePanes()
  const transparent = isOverlayPageRoute(pathname)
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
            <SideSafeArea>
              {panes ? (
                <Suspense fallback={null}>
                  <HomePanes>
                    <Slot />
                  </HomePanes>
                </Suspense>
              ) : (
                <Slot />
              )}
            </SideSafeArea>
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
