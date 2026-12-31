import { lazy, Suspense, useContext, useEffect, useState } from 'react'
import { View, StyleSheet } from 'react-native'
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import Animated from 'react-native-reanimated'
import { mobilePrSidebarStylesSheet } from '../source-control/review/pull-request/mobile-pr-sidebar-styles'
import { useMobileDockResize } from './use-mobile-dock-resize'
import { ITEMS_DOCK_MIN_WIDTH } from './session-panel-host'
import { HOST_DOCK_MAX_WIDTH, HOST_DOCK_MIN_WIDTH } from '../storage/preferences'
import type { SessionDockPanelContentProps } from './SessionDockPanelContent'
import type { ActivePanel } from './session-panel-host'
import { NAV_BAR_HEIGHT } from '../components/nav-bar/NavBar'
import { MotionView } from '../components/motion/css-transition'
import { useMotionState } from '../components/motion/page-motion'
import { CONTENT_RESIZE_MS, SHEET_CURVE } from '../components/motion/sheet-motion-values'
import { PaneHingeContext } from '../layout/pane-size'
import { OutsideNavRail } from '../layout/nav-rail-scope'
import { useThemedStyles } from '../theme/themed-styles'

type ColumnProps = SessionDockPanelContentProps & { availableWidth: number }
type Props = Omit<ColumnProps, 'activePanel'> & { activePanel: ActivePanel }
/** Off the edge and over it are on top of the session; beside it, the panel takes its own room. */
type DockPlace = 'away' | 'offEdge' | 'over' | 'beside'

// Panels load with the first dock open so phone sessions, which never dock, skip Source Control and Files code.
const SessionDockPanelContent = lazy(() =>
  import('./SessionDockPanelContent').then((module) => ({
    default: module.SessionDockPanelContent
  }))
)

/**
 * The docked panel. It slides in over the session's edge and only then takes its room, so the
 * session beside it lays out once; closing gives the room back first and slides out.
 */
export function SessionDockColumn({ activePanel, itemsOpen, ...column }: Props) {
  const open = activePanel !== null
  const [place, setPlace] = useState<DockPlace>(open ? 'beside' : 'away')
  // A closing panel leaves as it was; the session has already reset what it showed.
  const [shown, setShown] = useState({ activePanel, itemsOpen })
  if (open && (shown.activePanel !== activePanel || shown.itemsOpen !== itemsOpen)) {
    setShown({ activePanel, itemsOpen })
  }
  if (open && place === 'away') {
    setPlace('offEdge')
  } else if (!open && place === 'beside') {
    setPlace('over')
  }
  // Slides a commit after it is placed, so the motion has somewhere to run from.
  useEffect(() => {
    if (open) {
      setPlace((current) => (current === 'beside' ? current : 'over'))
    } else {
      setPlace((current) => (current === 'away' ? current : 'offEdge'))
    }
    const landed = setTimeout(() => setPlace(open ? 'beside' : 'away'), CONTENT_RESIZE_MS)
    return () => clearTimeout(landed)
  }, [open])
  if (place === 'away' || shown.activePanel === null) {
    return null
  }
  return (
    <DockColumn
      {...column}
      activePanel={shown.activePanel}
      itemsOpen={shown.itemsOpen}
      overlaid={place !== 'beside'}
      entered={place !== 'offEdge'}
    />
  )
}

// Keep drag width state in this subtree; terminal refits follow frame onLayout and need no width prop.
function DockColumn({
  overlaid,
  entered,
  activePanel,
  hostId,
  worktreeId,
  name,
  itemsOpen,
  itemsSlot,
  availableWidth,
  onRequestClose
}: ColumnProps & { overlaid: boolean; entered: boolean }) {
  const mobilePrSidebarStyles = useThemedStyles(mobilePrSidebarStylesSheet)
  const { widthStyle, resizeGesture } = useMobileDockResize(
    availableWidth,
    activePanel === 'items' ? ITEMS_DOCK_MIN_WIDTH : HOST_DOCK_MIN_WIDTH
  )
  const slide = useMotionState(
    { translateX: entered ? 0 : HOST_DOCK_MAX_WIDTH },
    { duration: CONTENT_RESIZE_MS, curve: SHEET_CURVE }
  )
  const hinge = useContext(PaneHingeContext)
  return (
    <Animated.View
      pointerEvents={entered ? 'auto' : 'none'}
      style={[
        styles.column,
        widthStyle,
        hinge && { width: availableWidth - hinge.end, marginLeft: hinge.end - hinge.start },
        overlaid && styles.overlaid
      ]}
    >
      <MotionView
        ref={slide.ref}
        style={[mobilePrSidebarStyles.dockColumn, styles.panel, overlaid && slide.style]}
      >
        {/* Dedicated drag handle over the dock's left border — a leaf overlay so the
            inner ScrollView can't intercept the gesture on Android. The native session has no
            gesture root above this column, so the strip brings its own. */}
        <GestureHandlerRootView style={styles.resizeHandle}>
          <GestureDetector gesture={resizeGesture}>
            <View style={StyleSheet.absoluteFill} />
          </GestureDetector>
        </GestureHandlerRootView>
        {/* The column frame paints at once; its panel fills in from local disk with no spinner. */}
        <Suspense fallback={null}>
          <OutsideNavRail>
            <SessionDockPanelContent
              activePanel={activePanel}
              hostId={hostId}
              worktreeId={worktreeId}
              name={name}
              itemsOpen={itemsOpen}
              itemsSlot={itemsSlot}
              onRequestClose={onRequestClose}
            />
          </OutsideNavRail>
        </Suspense>
      </MotionView>
    </Animated.View>
  )
}

const RESIZE_EDGE_WIDTH = 24

const styles = StyleSheet.create({
  column: { flexDirection: 'row' },
  overlaid: { position: 'absolute', top: 0, bottom: 0, right: 0, overflow: 'hidden' },
  panel: { flex: 1 },
  // Elevate the absolute grab strip so Android scroll content cannot steal its drag. Under the
  // header, whose ✕ it would half cover.
  resizeHandle: {
    position: 'absolute',
    top: NAV_BAR_HEIGHT,
    bottom: 0,
    left: 0,
    width: RESIZE_EDGE_WIDTH,
    zIndex: 20,
    elevation: 20
  }
})
