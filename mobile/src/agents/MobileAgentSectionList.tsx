import { WifiOff } from 'lucide-react-native'
import { useCallback, useMemo, type ReactElement } from 'react'
import {
  Animated,
  Platform,
  Pressable,
  Text,
  View,
  type SectionListData,
  type SectionListRenderItemInfo,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { useSharedNow } from '../hooks/use-now'
import type { HostProfile } from '../host-catalog/host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { HOME_ROW_TEXT_INSET, homeListStylesSheet } from '../home/home-list-styles'
import { MobileHomeSectionHeading } from '../home/MobileHomeSectionHeading'
import type { MobileHomeTabTitleState } from '../home/tabs/MobileHomeTabHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { formatTimeAgo } from '../worktree/agent-lineage/agent-row-display'
import type { AgentListGroupBy } from './agent-list-model'
import {
  AGENT_LIST_PAGE,
  GROUPS_PER_PAGE,
  type AgentListWindow,
  type AgentListWindowItem,
  type AgentListWindowSection
} from './agent-list-window'
import { MobileAgentListRow, WORKER_INDENT, type AgentListRowHandlers } from './MobileAgentListRows'
import {
  AgentRowVisibilityContext,
  useAgentListViewability
} from './presentation/agent-spinner-visibility'

export type AgentSectionListActions = Readonly<{
  /** Flips a coordinator's workers. */
  onToggle: (key: string) => void
  /** Flips a section's or group's disclosure; opening shows a full page. */
  onToggleSection: (entry: AgentListWindowSection) => void
  /** One more page past `shown`, the rows the section shows now. */
  onShowMore: (sectionKey: string, shown: number) => void
  onShowMoreWorkers: (rowKey: string) => void
  onShowMoreGroups: () => void
}>

/** The Agents tab's virtualized list: only the window's rows are ever handed over. */
export function MobileAgentSectionList(props: {
  window: AgentListWindow
  groupBy: AgentListGroupBy
  hosts: readonly HostProfile[]
  /** Workspace and project headers name their computer. */
  nameDesktop: boolean
  handlers: AgentListRowHandlers
  actions: AgentSectionListActions
  /** Done's "Clear": every clearable row in Done and Idle, not only the shown ones. */
  onClearDone?: () => void
  tabTitle: MobileHomeTabTitleState
  header: ReactElement
  empty: ReactElement | null
  refreshControl: ReactElement
  contentContainerStyle: StyleProp<ViewStyle>
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const viewability = useAgentListViewability(Platform.OS !== 'web')
  const { actions, handlers, window: listWindow } = props
  const hostById = useMemo(() => new Map(props.hosts.map((host) => [host.id, host])), [props.hosts])
  const results = listWindow.sections[0]
  const searching = results?.section.kind === 'search'

  const renderItem = useCallback(
    ({
      item,
      index,
      section
    }: SectionListRenderItemInfo<AgentListWindowItem, AgentListWindowSection>) => {
      const edges = [
        styles.cell,
        index === 0 && styles.cellFirst,
        index === section.data.length - 1 && section.remaining === 0 && styles.cellLast
      ]
      if (item.kind === 'workers-more') {
        return (
          <View style={edges}>
            <MorePager
              shown={Math.min(AGENT_LIST_PAGE, item.remaining)}
              remaining={item.remaining}
              inset={HOME_ROW_TEXT_INSET + WORKER_INDENT}
              onPress={() => actions.onShowMoreWorkers(item.coordinator)}
            />
          </View>
        )
      }
      return (
        <View style={edges}>
          <MobileAgentListRow
            row={item.row}
            host={hostById.get(item.row.hostId) ?? null}
            footer={section.section.footer}
            nameDesktop={section.section.nameDesktop}
            workersOpen={item.workersOpen}
            onToggleWorkers={actions.onToggle}
            handlers={handlers}
            visibilityKey={item.key}
          />
        </View>
      )
    },
    [actions, handlers, hostById, styles]
  )

  const renderSectionHeader = useCallback(
    ({ section }: { section: SectionListData<AgentListWindowItem, AgentListWindowSection> }) => {
      return (
        <View style={styles.inset}>
          <AgentSectionHeading
            entry={section}
            host={section.section.hostId ? (hostById.get(section.section.hostId) ?? null) : null}
            nameDesktop={props.nameDesktop}
            first={section.key === listWindow.sections[0]?.key}
            onToggle={section.toggleKey ? () => actions.onToggleSection(section) : undefined}
            onClear={section.section.kind === 'done' ? props.onClearDone : undefined}
          />
        </View>
      )
    },
    [actions, hostById, listWindow.sections, props.nameDesktop, props.onClearDone, styles]
  )

  const renderSectionFooter = useCallback(
    ({ section }: { section: SectionListData<AgentListWindowItem, AgentListWindowSection> }) =>
      section.remaining > 0 ? (
        <View style={[styles.cell, styles.cellLast, section.data.length === 0 && styles.cellFirst]}>
          {section.data.length > 0 ? <View style={homeListStyles.separator} /> : null}
          <MorePager
            shown={Math.min(AGENT_LIST_PAGE, section.remaining)}
            remaining={section.remaining}
            inset={HOME_ROW_TEXT_INSET}
            onPress={() => actions.onShowMore(section.key, section.total - section.remaining)}
          />
        </View>
      ) : null,
    [actions, homeListStyles, styles]
  )

  const groupsMore =
    listWindow.groupsRemaining > 0 ? (
      <View style={[styles.cell, styles.cellFirst, styles.cellLast, styles.groupsMore]}>
        <MorePager
          shown={Math.min(GROUPS_PER_PAGE, listWindow.groupsRemaining)}
          remaining={listWindow.groupsRemaining}
          inset={HOME_ROW_TEXT_INSET}
          noun={
            {
              status: '',
              workspace: t('agents.list.groupWorkspaces', 'workspaces'),
              project: t('agents.list.groupProjects', 'projects'),
              agent: t('agents.list.groupAgents', 'agents'),
              desktop: t('agents.list.groupComputers', 'computers')
            }[props.groupBy]
          }
          onPress={actions.onShowMoreGroups}
        />
      </View>
    ) : null

  return (
    <AgentRowVisibilityContext value={viewability.store}>
      <Animated.SectionList<AgentListWindowItem, AgentListWindowSection>
        {...props.tabTitle.scrollProps}
        {...viewability.listProps}
        sections={listWindow.sections}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        renderSectionHeader={renderSectionHeader}
        renderSectionFooter={renderSectionFooter}
        ItemSeparatorComponent={AgentSeparator}
        ListHeaderComponent={props.header}
        ListEmptyComponent={props.empty}
        ListFooterComponent={groupsMore}
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={7}
        // Avoid Android blanking clipped subviews inside a display:none tab pane on re-show.
        removeClippedSubviews={false}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        // RN Web dismisses on-drag for any scroll, including one caused by narrowing search.
        keyboardDismissMode={Platform.OS === 'web' ? 'none' : 'on-drag'}
        // Search pages as the reader nears its end; sections and groups page by explicit rows only.
        onEndReached={
          results && searching && results.remaining > 0
            ? () => actions.onShowMore(results.key, results.total - results.remaining)
            : undefined
        }
        refreshControl={props.refreshControl}
        contentContainerStyle={props.contentContainerStyle}
      />
    </AgentRowVisibilityContext>
  )
}

// A hairline on the card, under the next row's text; a worker's sits under its indented text.
function AgentSeparator(props: { trailingItem?: AgentListWindowItem }) {
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const next = props.trailingItem
  const depth = next?.kind === 'row' ? next.row.depth : 1
  return (
    <View style={styles.cell}>
      <View
        style={[
          homeListStyles.separator,
          { marginLeft: HOME_ROW_TEXT_INSET + depth * WORKER_INDENT }
        ]}
      />
    </View>
  )
}

/** "Show 25 more" on the rows' text rail, with what is left trailing; 25 or fewer left reads "Show N more". */
function MorePager(props: {
  shown: number
  remaining: number
  inset: number
  noun?: string
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const label = props.noun
    ? t('agents.list.showMoreGroups', 'Show {{shown}} more {{groups}}', {
        shown: props.shown,
        groups: props.noun
      })
    : t('agents.list.showMore', 'Show {{shown}} more', { shown: props.shown })
  const left =
    props.remaining > props.shown
      ? t('agents.list.remaining', '{{left}} remaining', { left: props.remaining })
      : null
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={left ? `${label}, ${left}` : label}
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.pager,
        { paddingLeft: props.inset },
        pressed && homeListStyles.rowPressed
      ]}
    >
      <Text style={styles.pagerLabel}>{label}</Text>
      {left ? <Text style={styles.pagerRemaining}>{left}</Text> : null}
    </Pressable>
  )
}

function AgentSectionHeading(props: {
  entry: AgentListWindowSection
  host: HostProfile | null
  nameDesktop: boolean
  first: boolean
  onToggle?: () => void
  onClear?: () => void
}) {
  const t = useMobileTranslation()
  const now = useSharedNow(30_000)
  const { entry } = props
  const { section } = entry
  const desktop = useHostDisplay(props.host).title
  const titles: Partial<Record<AgentListWindowSection['section']['kind'], string>> = {
    'needs-you': t('agents.sections.needsYou', 'Needs you'),
    failed: t('agents.sections.failed', 'Failed'),
    working: t('agents.sections.working', 'Working'),
    done: t('agents.sections.done', 'Done'),
    idle: t('agents.sections.idle', 'Idle'),
    search: t('agents.sections.results', 'Results'),
    desktop
  }
  const seen = section.lastSeen
  const seenAgo =
    seen?.at === undefined || now - seen.at < 60_000 ? null : formatTimeAgo(seen.at, now, t)
  const aside = seen
    ? seen.offline
      ? seen.at === undefined
        ? t('agents.sections.offline', 'Offline')
        : seenAgo
          ? t('agents.sections.offlineSeenAgo', 'Offline · seen {{ago}} ago', { ago: seenAgo })
          : t('agents.sections.offlineSeenJustNow', 'Offline · seen just now')
      : seenAgo
        ? t('agents.sections.seenAgo', 'Seen {{ago}} ago', { ago: seenAgo })
        : t('agents.sections.seenJustNow', 'Seen just now')
    : props.nameDesktop && (section.kind === 'workspace' || section.kind === 'project')
      ? desktop
      : undefined
  return (
    <MobileHomeSectionHeading
      title={titles[section.kind] ?? section.title ?? ''}
      count={entry.total}
      aside={props.onClear ? t('agents.sections.clear', 'Clear') : aside}
      asideIcon={seen?.offline ? WifiOff : undefined}
      onAsidePress={props.onClear}
      badge={
        entry.needsYou > 0
          ? {
              count: entry.needsYou,
              label:
                entry.needsYou === 1
                  ? t('agents.sections.needYouCount_one', '{{count}} needs you', { count: 1 })
                  : t('agents.sections.needYouCount_other', '{{count}} need you', {
                      count: entry.needsYou
                    })
            }
          : undefined
      }
      expanded={props.onToggle ? entry.open : undefined}
      onToggle={props.onToggle}
      first={props.first}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  inset: { paddingHorizontal: spacing.lg },
  // Each cell paints its slice of the card; the first and last round its corners.
  cell: { marginHorizontal: spacing.lg, backgroundColor: colors.sheetGroup, overflow: 'hidden' },
  cellFirst: { borderTopLeftRadius: radii.surface, borderTopRightRadius: radii.surface },
  cellLast: { borderBottomLeftRadius: radii.surface, borderBottomRightRadius: radii.surface },
  groupsMore: { marginTop: spacing.lg },
  pager: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    minHeight: 44,
    paddingRight: spacing.lg
  },
  pagerLabel: { fontSize: 15, fontWeight: '500', color: colors.accentBlue },
  pagerRemaining: { fontSize: 13, color: colors.textMuted, fontVariant: ['tabular-nums'] }
}))
