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
import { useSharedNowSnapshot } from '../hooks/use-now'
import type { HostProfile } from '../host-catalog/host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { HOME_ROW_TEXT_INSET, homeListStylesSheet } from '../home/home-list-styles'
import { MobileHomeSectionHeading } from '../home/MobileHomeSectionHeading'
import type { MobileHomeTabTitleState } from '../home/tabs/MobileHomeTabHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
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
  useAgentListViewability,
  useAgentSpinnerActive
} from './presentation/agent-spinner-visibility'

const sameNow = (now: number) => now
type ItemInfo = SectionListRenderItemInfo<AgentListWindowItem, AgentListWindowSection>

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
  empty: ReactElement | null
  refreshControl: ReactElement
  contentContainerStyle: StyleProp<ViewStyle>
  /** One-line rows on the page: no cards, no hairlines. */
  simple?: boolean
}) {
  const t = useMobileTranslation()
  const colorScheme = useMobileColorScheme()
  const styles = useThemedStyles(stylesSheet)
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const viewability = useAgentListViewability(Platform.OS !== 'web')
  const { actions, handlers, window: listWindow } = props
  const hostById = useMemo(() => new Map(props.hosts.map((host) => [host.id, host])), [props.hosts])
  const results = listWindow.sections[0]
  const searching = results?.section.kind === 'search'
  const simple = props.simple === true

  const renderItem = useCallback(
    ({ item, index, section }: ItemInfo) => {
      const edges = simple
        ? styles.simpleCell
        : [
            styles.cell,
            index === 0 && styles.cellFirst,
            index === section.data.length - 1 && section.remaining === 0 && styles.cellLast
          ]
      if (item.kind === 'workers-more') {
        return (
          <View style={edges}>
            <MorePager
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
            simple={simple}
          />
        </View>
      )
    },
    [actions, handlers, hostById, styles, simple]
  )

  const renderSectionHeader = useCallback(
    ({ section }: { section: SectionListData<AgentListWindowItem, AgentListWindowSection> }) => (
      <View style={styles.inset}>
        <AgentSectionHeading
          entry={section}
          host={section.section.hostId ? (hostById.get(section.section.hostId) ?? null) : null}
          nameDesktop={props.nameDesktop}
          first={section.key === listWindow.sections[0]?.key}
          onToggle={section.disclosureKey ? () => actions.onToggleSection(section) : undefined}
          onClear={!simple && section.section.kind === 'done' ? props.onClearDone : undefined}
          simple={simple}
        />
      </View>
    ),
    [actions, hostById, listWindow.sections, props.nameDesktop, props.onClearDone, styles, simple]
  )

  const { onClearDone } = props
  const renderSectionFooter = useCallback(
    ({ section }: { section: SectionListData<AgentListWindowItem, AgentListWindowSection> }) => {
      // Simple keeps Done's Clear off the heading, where it sat beside the fold chevron.
      const clear =
        simple && onClearDone && section.section.kind === 'done' && section.data.length > 0
      if (section.remaining === 0 && !clear) {
        return null
      }
      return (
        <View
          style={
            simple
              ? styles.simpleCell
              : [styles.cell, styles.cellLast, section.data.length === 0 && styles.cellFirst]
          }
        >
          {section.data.length > 0 && !simple ? <View style={homeListStyles.separator} /> : null}
          {section.remaining > 0 ? (
            <MorePager
              remaining={section.remaining}
              inset={HOME_ROW_TEXT_INSET}
              onPress={() => actions.onShowMore(section.key, section.total - section.remaining)}
            />
          ) : null}
          {clear ? (
            <MorePager
              remaining={0}
              inset={HOME_ROW_TEXT_INSET}
              label={t('agents.sections.clearAll', 'Clear all')}
              onPress={onClearDone}
            />
          ) : null}
        </View>
      )
    },
    [actions, homeListStyles, styles, simple, onClearDone, t]
  )

  const groupsShown = Math.min(GROUPS_PER_PAGE, listWindow.groupsRemaining)
  const count = { count: groupsShown }
  const one = groupsShown === 1
  const groupsLabel = {
    status: undefined,
    workspace: one
      ? t('agents.list.showMoreWorkspaces_one', 'Show {{count}} more workspace', count)
      : t('agents.list.showMoreWorkspaces_other', 'Show {{count}} more workspaces', count),
    project: one
      ? t('agents.list.showMoreProjects_one', 'Show {{count}} more project', count)
      : t('agents.list.showMoreProjects_other', 'Show {{count}} more projects', count),
    agent: one
      ? t('agents.list.showMoreAgents_one', 'Show {{count}} more agent', count)
      : t('agents.list.showMoreAgents_other', 'Show {{count}} more agents', count),
    desktop: one
      ? t('agents.list.showMoreComputers_one', 'Show {{count}} more computer', count)
      : t('agents.list.showMoreComputers_other', 'Show {{count}} more computers', count)
  }[props.groupBy]
  const groupsMore =
    listWindow.groupsRemaining > 0 ? (
      <View
        style={
          simple
            ? [styles.simpleCell, styles.groupsMore]
            : [styles.cell, styles.cellFirst, styles.cellLast, styles.groupsMore]
        }
      >
        <MorePager
          shown={groupsShown}
          remaining={listWindow.groupsRemaining}
          inset={HOME_ROW_TEXT_INSET}
          label={groupsLabel}
          onPress={actions.onShowMoreGroups}
        />
      </View>
    ) : undefined

  return (
    <AgentRowVisibilityContext value={viewability.store}>
      <Animated.SectionList<AgentListWindowItem, AgentListWindowSection>
        {...props.tabTitle.scrollProps}
        {...viewability.listProps}
        sections={listWindow.sections}
        extraData={colorScheme}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        renderSectionHeader={renderSectionHeader}
        renderSectionFooter={renderSectionFooter}
        ItemSeparatorComponent={simple ? undefined : AgentSeparator}
        ListEmptyComponent={props.empty ?? undefined}
        ListFooterComponent={groupsMore}
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={5}
        // Avoid Android blanking clipped subviews inside a display:none tab pane on re-show.
        removeClippedSubviews={false}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        // RN Web dismisses on-drag for any scroll, including one caused by narrowing search.
        keyboardDismissMode={Platform.OS === 'web' ? 'none' : 'on-drag'}
        // Search pages as the reader nears its end; sections and groups page by explicit rows only.
        onEndReachedThreshold={0.5}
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
  const depth = props.trailingItem?.kind === 'row' ? props.trailingItem.row.depth : 1
  const inset = { marginLeft: HOME_ROW_TEXT_INSET + depth * WORKER_INDENT }
  return (
    <View style={styles.cell}>
      <View style={[homeListStyles.separator, inset]} />
    </View>
  )
}

/** "Show 25 more" on the rows' text rail, with what is left trailing; 25 or fewer left reads "Show N more". */
function MorePager(props: {
  shown?: number
  remaining: number
  inset: number
  /** The groups' own words; rows read "Show N more". */
  label?: string
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const shown = props.shown ?? Math.min(AGENT_LIST_PAGE, props.remaining)
  const label = props.label ?? t('agents.list.showMore', 'Show {{shown}} more', { shown })
  const left =
    props.remaining > shown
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
  /** Simple headings drop the plain count; the red needs-you count stays. */
  simple: boolean
}) {
  const t = useMobileTranslation()
  const { entry } = props
  const { section } = entry
  // Only a last-seen computer's header names an age, so only it ticks with the clock.
  const active = useAgentSpinnerActive()
  const now = useSharedNowSnapshot(30_000, sameNow, active && section.lastSeen?.at !== undefined)
  const desktop = useHostDisplay(props.host).title
  const needYou =
    entry.needsYou === 1
      ? t('agents.sections.needYouCount_one', '{{count}} needs you', { count: 1 })
      : t('agents.sections.needYouCount_other', '{{count}} need you', { count: entry.needsYou })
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
      count={props.simple ? undefined : entry.total}
      flush={props.simple}
      aside={props.onClear ? t('agents.sections.clear', 'Clear') : aside}
      asideIcon={seen?.offline ? WifiOff : undefined}
      onAsidePress={props.onClear}
      badge={entry.needsYou > 0 ? { count: entry.needsYou, label: needYou } : undefined}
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
  simpleCell: { backgroundColor: colors.groupedPage },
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
