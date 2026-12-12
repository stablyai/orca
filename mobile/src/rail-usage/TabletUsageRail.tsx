import { useCallback, useState } from 'react'
import { Platform, Pressable, View, type LayoutChangeEvent, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { PanelRightClose, PanelRightOpen } from 'lucide-react-native'
import type { AccountsSnapshot } from '../accounts/accounts-snapshot'
import { useAccountsSnapshot } from '../composer-usage/accounts-snapshot-store'
import { composerInputStylesSheet } from '../components/composer-input/composer-input-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useReservedRegions } from '../layout/reserved-regions'
import { useResponsiveLayout } from '../layout/responsive-layout'
import { useSideRailStrip } from '../layout/side-rail'
import { radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { listRailUsage } from './rail-usage-model'
import { RailUsageStack, STANDALONE_RING_DIAMETER } from './RailUsageStack'
import { useHostRailBotsSource } from './use-host-rail-bots'
import {
  setTabletUsageRailExpanded,
  useTabletUsageRailExpanded
} from './tablet-usage-rail-preference'

// Room for a ring and the percent label that overhangs its sides.
const EXPANDED_WIDTH = STANDALONE_RING_DIAMETER + spacing.md * 2
const COLLAPSED_WIDTH = 44
const COMPACT_EXPANDED_WIDTH = 56
const ANDROID_TOGGLE_SIZE = 48
const FLOATING_TOGGLE_FACE_SIZE = spacing.lg * 2

export type TabletUsageRailState = {
  hostId: string
  snapshot: AccountsSnapshot | null
  compact: boolean
  expanded: boolean
  floatingToggle: boolean
  /** Space reserved beside the page. */
  width: number
  /** The page's top edge, which the rail starts level with. */
  top: number
  /** Keeps the page clear of the rail. */
  pageStyle: ViewStyle | null
  onPageLayout: (event: LayoutChangeEvent) => void
}

/**
 * A rail beside the shell page on wide windows and Android cover-sized windows.
 */
export function useTabletUsageRail(
  hostId: string,
  onShellLayout: (event: LayoutChangeEvent) => void,
  allowed: boolean
): TabletUsageRailState {
  const { isLandscape, isTabletLayout, isWideLayout } = useResponsiveLayout()
  const strip = useSideRailStrip()
  const { hasFoldDivision } = useReservedRegions()
  const android = Platform.OS === 'android'
  const compact = android && !isLandscape && !isTabletLayout
  const room = allowed && (isWideLayout || compact) && strip === null && hasFoldDivision !== true
  const { client } = useHostClient(hostId)
  const expanded = useTabletUsageRailExpanded(compact)
  const snapshot = useAccountsSnapshot(room && (!compact || expanded) ? client : null)
  const [top, setTop] = useState(0)
  const onPageLayout = useCallback(
    (event: LayoutChangeEvent) => {
      setTop(event.nativeEvent.layout.y)
      onShellLayout(event)
    },
    [onShellLayout]
  )
  const available = room && (compact || listRailUsage(snapshot).length > 0)
  const floatingToggle = available && android && !expanded
  let width = 0
  if (available && !floatingToggle) {
    width = expanded ? (compact ? COMPACT_EXPANDED_WIDTH : EXPANDED_WIDTH) : COLLAPSED_WIDTH
  }
  return {
    hostId,
    snapshot,
    compact,
    expanded,
    floatingToggle,
    width,
    top,
    pageStyle: width > 0 ? { marginRight: width } : null,
    onPageLayout
  }
}

/** The Duo rail's usage rings in a right-hand column beside the page, folded to its toggle on request. */
export function TabletUsageRail({
  rail
}: {
  rail: TabletUsageRailState
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const bots = useHostRailBotsSource(rail.width > 0 && rail.expanded ? rail.hostId : null)
  if (rail.width === 0 && !rail.floatingToggle) {
    return null
  }
  const Icon = rail.expanded ? PanelRightClose : PanelRightOpen
  const icon = <Icon size={18} color={colors.textSecondary} strokeWidth={2} />
  const toggle = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        rail.expanded
          ? t('tabletUsageRail.collapse', 'Hide usage rail')
          : t('tabletUsageRail.expand', 'Show usage rail')
      }
      accessibilityState={{ expanded: rail.expanded }}
      hitSlop={rail.floatingToggle ? 0 : 6}
      onPress={() => setTabletUsageRailExpanded(!rail.expanded, rail.compact)}
      style={({ pressed }) => [
        composerInputStyles.ghostButton,
        (rail.compact || rail.floatingToggle) && styles.androidToggle,
        rail.floatingToggle && [
          styles.floatingToggle,
          { top: Math.max(rail.top, insets.top) + ANDROID_TOGGLE_SIZE + spacing.md }
        ],
        pressed && composerInputStyles.pressed
      ]}
      testID="tablet-usage-rail-toggle"
    >
      {rail.floatingToggle ? <View style={styles.floatingToggleFace}>{icon}</View> : icon}
    </Pressable>
  )
  if (rail.floatingToggle) {
    return toggle
  }
  return (
    <View
      style={[
        styles.rail,
        {
          top: rail.top,
          width: rail.width,
          paddingTop: Math.max(0, insets.top - rail.top) + spacing.sm,
          paddingBottom: insets.bottom
        }
      ]}
      testID="tablet-usage-rail"
    >
      {toggle}
      {rail.expanded ? (
        <RailUsageStack
          snapshot={rail.snapshot}
          bots={bots}
          layout={rail.compact ? 'compact' : 'tablet'}
        />
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  rail: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    alignItems: 'center',
    borderLeftWidth: 1,
    borderLeftColor: colors.borderSubtle,
    backgroundColor: colors.bgBase
  },
  androidToggle: {
    width: ANDROID_TOGGLE_SIZE,
    height: ANDROID_TOGGLE_SIZE
  },
  floatingToggle: {
    position: 'absolute',
    right: 0
  },
  floatingToggleFace: {
    width: FLOATING_TOGGLE_FACE_SIZE,
    height: FLOATING_TOGGLE_FACE_SIZE,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
