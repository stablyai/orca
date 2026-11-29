import { memo, useCallback, useMemo } from 'react'
import { Bell } from 'lucide-react-native'
import { FlatList, Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AgentSpinner } from '../agents/presentation/AgentSpinner'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import {
  getWorktreeDotStatus,
  hasWorktreeAgentState
} from '../worktree/workspace-list/workspace-list-ordering'
import type { Worktree, WorktreeRowView } from '../worktree/workspace-list/workspace-list-types'
import { WORKTREE_ROW_LAYOUT } from '../worktree/row-presentation/worktree-list-row-layout'
import type { HostScreenController } from './use-host-screen-controller'

type RailRow = {
  key: string
  row: Worktree
  view: WorktreeRowView
  /** The project's name, which leads the row. */
  project: string
  /** The branch, when it says more than the project's default checkout. */
  branch: string | null
}

const RAIL_ROW_HEIGHT = 32

/**
 * The workspace list folded down to a narrow column. The project leads and the workspace's own name
 * follows, so a column of same-named worktrees still tells its rows apart.
 */
export const HostWorkspaceRailList = memo(function HostWorkspaceRailList({
  controller
}: {
  controller: HostScreenController
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const { actions, sectionsResult } = controller
  const rows = useMemo<RailRow[]>(() => {
    const collected: RailRow[] = []
    for (const section of sectionsResult.sections) {
      for (const item of section.data) {
        const name = item.row.displayName || item.row.repo
        const project = item.row.repo || name
        // A worktree whose name repeats the project still needs its qualifier, or two rows read alike.
        const repeats = name === project
        collected.push({
          key: item.view.sectionListKey ?? item.row.worktreeId,
          row: item.row,
          view: item.view,
          project,
          branch: repeats
            ? item.row.isMainWorktree === true
              ? null
              : t('hostScreen.workspaceRail.worktree', 'worktree')
            : name
        })
      }
    }
    return collected
  }, [sectionsResult.sections, t])
  const openRow = useCallback((row: Worktree) => actions.openWorktreeSession(row), [actions])
  const renderItem = useCallback(
    ({ item }: { item: RailRow }) => {
      const status = hasWorktreeAgentState(item.row) ? getWorktreeDotStatus(item.row) : null
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={item.branch ? `${item.project}, ${item.branch}` : item.project}
          accessibilityState={{ selected: item.row.isActive }}
          style={({ pressed }) => [
            styles.row,
            item.row.isActive && styles.rowActive,
            pressed && styles.rowPressed
          ]}
          onPress={() => openRow(item.row)}
          onLongPress={() => controller.state.setActionTarget(item.row)}
          delayLongPress={400}
        >
          <View style={styles.mark}>
            <AgentSpinner status={status} workingMode={item.row.workingMode} />
            {item.row.unread ? (
              <Bell size={9} color={colors.statusAmber} fill={colors.statusAmber} />
            ) : null}
          </View>
          <Text
            style={[styles.project, item.row.isActive && styles.projectActive]}
            numberOfLines={1}
          >
            {item.project}
            {item.branch ? <Text style={styles.branch}> · {item.branch}</Text> : null}
          </Text>
        </Pressable>
      )
    },
    [controller.state, openRow, styles]
  )
  if (rows.length === 0) {
    return (
      <Text style={styles.empty}>
        {t('hostScreen.workspaceRail.noWorkspaces', 'No workspaces')}
      </Text>
    )
  }
  return (
    <FlatList
      data={rows}
      keyExtractor={(item) => item.key}
      renderItem={renderItem}
      contentContainerStyle={{ paddingTop: spacing.xs, paddingBottom: insets.bottom + spacing.xs }}
      keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: colors.bgPanel }}
    />
  )
})

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    height: RAIL_ROW_HEIGHT,
    paddingHorizontal: spacing.xs,
    borderRadius: 6,
    marginHorizontal: 4
  },
  rowActive: { backgroundColor: colors.bgRaised },
  rowPressed: { backgroundColor: colors.translucentFill },
  mark: {
    width: WORKTREE_ROW_LAYOUT.indicatorWidth,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1
  },
  project: { flexShrink: 1, fontSize: 12, fontWeight: '500', color: colors.textPrimary },
  projectActive: { fontWeight: '600' },
  // Muted and trailing, so it reads as a qualifier rather than a second name.
  branch: { fontSize: 10.5, fontWeight: '400', color: colors.textMuted },
  empty: {
    paddingHorizontal: spacing.sm,
    paddingTop: spacing.sm,
    fontSize: 12,
    color: colors.textMuted
  }
}))
