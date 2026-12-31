import { useLayoutEffect, type ReactNode } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'
import { usePathname, useRouter, type Href } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { MobileHomeScreen } from './MobileHomeScreen'
import { setOpensBeside } from '../navigation/open-beside.web'
import { RouteShownContext } from '../navigation/route-shown'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { getResponsiveLayoutMetrics } from '../layout/responsive-layout-metrics'
import { OutsideNavRail } from '../layout/nav-rail-scope'
import { PaneWidthContext } from '../layout/pane-size'

const LIST_WIDTH = 320

/** An iPhone Duo's Home: its list beside the screen it opened, or one of them at a time on the closed phone. */
export function HomePanes({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(stylesSheet)
  const { width, height } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const wide = getResponsiveLayoutMetrics(width, height).isWideLayout
  const atHome = !usePathname().startsWith('/h/')
  const inner = width - insets.left - insets.right
  useLayoutEffect(() => {
    if (!wide) {
      return
    }
    setOpensBeside((hostId, { name, params }) => {
      router.replace({ pathname: `/h/${name}`, params: { ...params, hostId } } as Href)
    })
    return () => setOpensBeside(null)
  }, [wide, router])
  return (
    <View style={styles.row}>
      <View style={[wide ? { width: LIST_WIDTH } : styles.fill, !wide && !atHome && styles.hidden]}>
        <PaneWidthContext value={wide ? LIST_WIDTH : null}>
          <RouteShownContext value={wide || atHome}>
            {wide ? (
              <OutsideNavRail>
                <MobileHomeScreen />
              </OutsideNavRail>
            ) : (
              <MobileHomeScreen />
            )}
          </RouteShownContext>
        </PaneWidthContext>
      </View>
      <View style={[styles.detail, !wide && atHome && styles.hidden, wide && styles.divided]}>
        <PaneWidthContext value={wide ? inner - LIST_WIDTH : null}>{children}</PaneWidthContext>
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: { flex: 1, flexDirection: 'row' },
  fill: { flex: 1 },
  hidden: { display: 'none' },
  detail: { flex: 1, minWidth: 0 },
  divided: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.separator }
}))
