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
import { spacing } from '../theme/mobile-theme'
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
const COMPACT_TOGGLE_SIZE = 48

export type TabletUsageRailState = {
  hostId: string
  snapshot: AccountsSnapshot | null
  compact: boolean
  expanded: boolean
  /** 0 while the rail is hidden. */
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
  const compact = Platform.OS === 'android' && !isLandscape && !isTabletLayout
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
  let width = 0
  if (room && compact) {
    width = expanded ? COMPACT_EXPANDED_WIDTH : COMPACT_TOGGLE_SIZE + 1
  } else if (room && listRailUsage(snapshot).length > 0) {
    width = expanded ? EXPANDED_WIDTH : COLLAPSED_WIDTH
  }
  return {
    hostId,
    snapshot,
    compact,
    expanded,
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
  if (rail.width === 0) {
    return null
  }
  const Icon = rail.expanded ? PanelRightClose : PanelRightOpen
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
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          rail.expanded
            ? t('tabletUsageRail.collapse', 'Hide usage rail')
            : t('tabletUsageRail.expand', 'Show usage rail')
        }
        accessibilityState={{ expanded: rail.expanded }}
        hitSlop={6}
        onPress={() => setTabletUsageRailExpanded(!rail.expanded, rail.compact)}
        style={({ pressed }) => [
          composerInputStyles.ghostButton,
          rail.compact && styles.compactToggle,
          pressed && composerInputStyles.pressed
        ]}
        testID="tablet-usage-rail-toggle"
      >
        <Icon size={18} color={colors.textSecondary} strokeWidth={2} />
      </Pressable>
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
  compactToggle: {
    width: COMPACT_TOGGLE_SIZE,
    height: COMPACT_TOGGLE_SIZE
  }
}))
