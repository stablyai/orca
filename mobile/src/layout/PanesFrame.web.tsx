import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { useSafeAreaFrame } from 'react-native-safe-area-context'
import { RouteShownContext } from '../navigation/route-shown'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { HostSidebarShownContext } from './host-sidebar-reveal'
import { OutsideNavRail } from './nav-rail-scope'
import { PaneWidthContext } from './pane-size'

const LIST_WIDTH = 320

/**
 * A list beside the screen it opened, on an opened iPhone Duo; closed, one of them at a time. Both stay
 * mounted across a fold, so neither loses its place.
 */
export function PanesFrame({
  wide,
  atList,
  folded = false,
  list,
  onUseScreen,
  children
}: {
  wide: boolean
  /** The list is what a closed phone shows. */
  atList: boolean
  /** The list is away, and the screen has the whole width. */
  folded?: boolean
  list: ReactNode
  /** A touch or a key in the screen. */
  onUseScreen?: () => void
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  // The window less its side strip.
  const room = useSafeAreaFrame().width
  return (
    <View style={styles.row}>
      <View style={[wide ? styles.list : styles.fill, (wide ? folded : !atList) && styles.hidden]}>
        <PaneWidthContext value={wide ? LIST_WIDTH : null}>
          <RouteShownContext value={wide || atList}>
            <OutsideNavRail when={wide}>{list}</OutsideNavRail>
          </RouteShownContext>
        </PaneWidthContext>
      </View>
      <View
        onTouchStart={onUseScreen}
        onKeyDownCapture={onUseScreen}
        style={[styles.fill, wide && !folded && styles.divided, !wide && atList && styles.hidden]}
      >
        <PaneWidthContext value={wide ? room - (folded ? 0 : LIST_WIDTH) : null}>
          <HostSidebarShownContext value={wide}>{children}</HostSidebarShownContext>
        </PaneWidthContext>
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: { flex: 1, flexDirection: 'row' },
  list: { width: LIST_WIDTH },
  fill: { flex: 1, minWidth: 0 },
  hidden: { display: 'none' },
  divided: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.separator }
}))
