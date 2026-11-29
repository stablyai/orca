import { useState } from 'react'
import { PanelLeftOpen, Plus, Search, SlidersHorizontal, X } from 'lucide-react-native'
import { Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { MobileSearchField } from '../components/controls/MobileSearchField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { HostScreenController, HostScreenProps } from './use-host-screen-controller'
import { useHostScreenController } from './use-host-screen-controller'
import { HostWorkspaceRailList } from './host-workspace-rail-list'

/** The compact column's width: a project and its branch, well short of the full sidebar's 340. */
const HOST_SIDEBAR_RAIL_WIDTH = 200

/**
 * The workspace sidebar collapsed on a tablet: the actions its bottom bar owns stay a column of
 * glyphs, and the workspaces stay listed beneath them in a narrow, quiet form, so the session keeps
 * most of the canvas without hiding which work is running.
 */
export function HostSidebarRail(props: HostScreenProps & { onExpand: () => void }) {
  const controller = useHostScreenController(props)
  return <HostSidebarRailView controller={controller} onExpand={props.onExpand} />
}

export function HostSidebarRailView({
  controller,
  onExpand
}: {
  controller: HostScreenController
  onExpand: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const { actions, activeFilterCount, connState, state } = controller
  const [searchOpen, setSearchOpen] = useState(false)
  if (searchOpen) {
    return (
      <View style={[styles.column, styles.searchRail, { paddingTop: insets.top + spacing.xs }]}>
        <MobileSearchField
          autoFocus
          value={state.search}
          onChangeText={state.setSearch}
          placeholder={t('hostScreen.hostBottomBar.search', 'Search')}
          onBlur={() => setSearchOpen(false)}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('common.cancel', 'Cancel')}
          onPress={() => {
            state.setSearch('')
            setSearchOpen(false)
          }}
          style={styles.closeSearch}
        >
          <X size={16} color={colors.textSecondary} />
        </Pressable>
      </View>
    )
  }
  return (
    <View style={[styles.column, { paddingTop: insets.top }]}>
      {/* One toolbar row, like the session header's, so the column reads as chrome, not a list of icons. */}
      <View style={styles.toolbar}>
        <NavBarButton
          icon={PanelLeftOpen}
          accessibilityLabel={t('session.header.showSidebar', 'Show sidebar')}
          onPress={onExpand}
        />
        {connState === 'connected' ? (
          <NavBarButton
            icon={Plus}
            accessibilityLabel={t('hostScreen.hostBottomBar.newWorkspace', 'New workspace')}
            onPress={actions.openNewWorktreeModal}
          />
        ) : null}
        <NavBarButton
          icon={Search}
          accessibilityLabel={t('hostScreen.hostBottomBar.search', 'Search')}
          active={state.search !== ''}
          onPress={() => setSearchOpen(true)}
        />
        <NavBarButton
          icon={SlidersHorizontal}
          accessibilityLabel={t('hostScreen.hostBottomBar.workspaceOptions', 'Workspace options')}
          badge={
            activeFilterCount > 0
              ? { count: activeFilterCount, color: colors.agentQuestion }
              : undefined
          }
          onPress={() => state.setShowWorkspaceOptions(true)}
        />
      </View>
      <View style={styles.list}>
        <HostWorkspaceRailList controller={controller} />
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  column: {
    width: HOST_SIDEBAR_RAIL_WIDTH,
    flexDirection: 'column',
    backgroundColor: colors.bgPanel,
    borderRightWidth: 1,
    borderRightColor: colors.borderSubtle
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: spacing.xs,
    paddingTop: spacing.xs,
    paddingBottom: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  list: { flex: 1, minHeight: 0 },
  // The field needs the canvas a search reads on; the column widens until it is dismissed.
  searchRail: {
    width: 260,
    paddingHorizontal: spacing.sm,
    gap: spacing.xs
  },
  closeSearch: {
    minHeight: 32,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
