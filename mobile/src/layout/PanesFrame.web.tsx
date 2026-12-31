import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { useSafeAreaFrame } from 'react-native-safe-area-context'
import { RouteShownContext } from '../navigation/route-shown'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { HostSidebarShownContext } from './host-sidebar-reveal'
import { OutsideNavRail } from './nav-rail-scope'
import { PaneHingeContext, PaneWidthContext } from './pane-size'
import { useFoldSplit } from './use-fold-split'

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
  const { x: left, width: room } = useSafeAreaFrame()
  // Half folded like a book, each side keeps to its own half and the hinge stays clear.
  const split = useFoldSplit()
  const hinge =
    wide && split?.axis === 'vertical' ? { start: split.start - left, end: split.end - left } : null
  const listWidth = hinge?.start ?? LIST_WIDTH
  const screenStart = folded ? 0 : (hinge?.end ?? LIST_WIDTH)
  return (
    <View style={styles.row}>
      <View
        style={[
          wide ? { width: listWidth } : styles.fill,
          (wide ? folded : !atList) && styles.hidden
        ]}
      >
        <PaneWidthContext value={wide ? listWidth : null}>
          <RouteShownContext value={wide || atList}>
            <OutsideNavRail when={wide}>{list}</OutsideNavRail>
          </RouteShownContext>
        </PaneWidthContext>
      </View>
      <View
        onTouchStart={onUseScreen}
        onKeyDownCapture={onUseScreen}
        style={[
          styles.fill,
          wide && !folded && (hinge ? { marginLeft: hinge.end - hinge.start } : styles.divided),
          !wide && atList && styles.hidden
        ]}
      >
        <PaneWidthContext value={wide ? room - screenStart : null}>
          <PaneHingeContext
            value={
              folded && hinge ? { past: room - hinge.end, gap: hinge.end - hinge.start } : null
            }
          >
            <HostSidebarShownContext value={wide}>{children}</HostSidebarShownContext>
          </PaneHingeContext>
        </PaneWidthContext>
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: { flex: 1, flexDirection: 'row' },
  fill: { flex: 1, minWidth: 0 },
  hidden: { display: 'none' },
  divided: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.separator }
}))
