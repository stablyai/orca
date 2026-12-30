import { lazy, Suspense } from 'react'
import { View, StyleSheet } from 'react-native'
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import Animated from 'react-native-reanimated'
import { mobilePrSidebarStylesSheet } from '../source-control/review/pull-request/mobile-pr-sidebar-styles'
import { useMobileDockResize } from './use-mobile-dock-resize'
import { ITEMS_DOCK_MIN_WIDTH } from './session-panel-host'
import { HOST_DOCK_MIN_WIDTH } from '../storage/preferences'
import type { SessionDockPanelContentProps } from './SessionDockPanelContent'
import { useThemedStyles } from '../theme/themed-styles'

type Props = SessionDockPanelContentProps & { availableWidth: number }

// Panels load with the first dock open so phone sessions, which never dock, skip Source Control and Files code.
const SessionDockPanelContent = lazy(() =>
  import('./SessionDockPanelContent').then((module) => ({
    default: module.SessionDockPanelContent
  }))
)

// Keep drag width state in this subtree; terminal refits follow frame onLayout and need no width prop.
export function SessionDockColumn({
  activePanel,
  hostId,
  worktreeId,
  name,
  itemsOpen,
  itemsSlot,
  availableWidth,
  onRequestClose
}: Props) {
  const mobilePrSidebarStyles = useThemedStyles(mobilePrSidebarStylesSheet)
  const { widthStyle, resizeGesture } = useMobileDockResize(
    availableWidth,
    activePanel === 'items' ? ITEMS_DOCK_MIN_WIDTH : HOST_DOCK_MIN_WIDTH
  )
  return (
    <Animated.View style={[mobilePrSidebarStyles.dockColumn, widthStyle]}>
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
        <SessionDockPanelContent
          activePanel={activePanel}
          hostId={hostId}
          worktreeId={worktreeId}
          name={name}
          itemsOpen={itemsOpen}
          itemsSlot={itemsSlot}
          onRequestClose={onRequestClose}
        />
      </Suspense>
    </Animated.View>
  )
}

const RESIZE_EDGE_WIDTH = 24

const styles = StyleSheet.create({
  // Elevate the absolute grab strip so Android scroll content cannot steal its drag.
  resizeHandle: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    width: RESIZE_EDGE_WIDTH,
    zIndex: 20,
    elevation: 20
  }
})
