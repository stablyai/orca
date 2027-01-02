import { ChevronDown, ChevronUp, Plus, WifiOff } from 'lucide-react-native'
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
import { FoldFooter, FoldRow, useSectionFolds } from '../components/list/section-fold'
import { ListMoves } from '../components/motion/ListMoves'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import type { HostProfile } from '../host-catalog/host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { HOME_ROW_TEXT_INSET, homeListStylesSheet } from '../home/home-list-styles'
import { MobileHomeSectionHeading } from '../home/MobileHomeSectionHeading'
import type { MobileHomeTabTitleState } from '../home/tabs/MobileHomeTabHeader'
import type { OrderHoldProps } from '../home/tabs/use-list-order-hold'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { closeSwipedRow } from '../components/list/swiped-row'
import { LIST_LEADING_SLOT } from '../components/list/ListRow'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors, useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { prStateWord } from '../source-control/review/pull-request/checks/pr-checks-presentation'
import { formatTimeAgo } from '../worktree/agent-lineage/agent-row-display'
import {
  isThreadPlaceSection,
  NO_PULL_REQUEST,
  type AgentListGroupBy,
  type AgentListSection,
  type AgentListSectionKind
} from './agent-list-model'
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
import { dragDismissesKeyboard } from '../platform/keyboard/drag-dismisses-keyboard'

const sameNow = (now: number) => now
/** Whether the section's heading says which computer its rows are on. */
const namesComputer = (kind: AgentListSectionKind, several: boolean) =>
  kind === 'desktop' || (several && (kind === 'workspace' || kind === 'project'))
const foldKeyOf = (section: AgentListWindowSection) => section.key
const isClosed = (section: AgentListWindowSection) => !section.open
const withData = (
  section: AgentListWindowSection,
  data: readonly AgentListWindowItem[]
): AgentListWindowSection => ({ ...section, data })
type ItemInfo = SectionListRenderItemInfo<AgentListWindowItem, AgentListWindowSection>

export type AgentSectionListActions = Readonly<{
  /** Flips a coordinator's workers. */
  onToggle: (key: string) => void
  /** Flips a section's or group's disclosure; opening shows a full page. */
  onToggleSection: (entry: AgentListWindowSection) => void
  /** One more page past `shown`. */
  onShowMore: (sectionKey: string, shown: number) => void
  /** Back to the section's first slice. */
  onShowFewer: (sectionKey: string) => void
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
  /** Renders a `+` button on project headings to start a thread in that project. */
  onNewInProject?: (section: AgentListSection) => void
  tabTitle?: MobileHomeTabTitleState
  holdProps: OrderHoldProps
  empty: ReactElement | null
  /** Stands where the open threads would, over Snoozed and Done. */
  header: ReactElement | null
  refreshControl: ReactElement
  contentContainerStyle: StyleProp<ViewStyle>
}) {
  const t = useMobileTranslation()
  const colorScheme = useMobileColorScheme()
  const styles = useThemedStyles(stylesSheet)
  const viewability = useAgentListViewability(Platform.OS !== 'web')
  const { actions, handlers, window: listWindow } = props
  const hostById = useMemo(() => new Map(props.hosts.map((host) => [host.id, host])), [props.hosts])
  const reduced = useReduceMotion()
  const folds = useSectionFolds<AgentListWindowItem, AgentListWindowSection>({
    sections: listWindow.sections,
    foldKeyOf,
    isClosed,
    withData,
    reduced
  })
  const { begin: beginFold, phaseOf } = folds
  const results = listWindow.sections[0]
  const searching = results?.section.kind === 'search'

  const firstKey = listWindow.sections[0]?.key
  const renderItem = useCallback(
    ({ item, index, section }: ItemInfo) => {
      const edges = styles.cell
      const phase = phaseOf(section, index)
      if (item.kind === 'workers-more') {
        return (
          <FoldRow phase={phase} reduced={reduced}>
            <View style={edges}>
              <MorePager
                remaining={item.remaining}
                inset={HOME_ROW_TEXT_INSET + WORKER_INDENT}
                onPress={() => actions.onShowMoreWorkers(item.coordinator)}
              />
            </View>
          </FoldRow>
        )
      }
      return (
        <FoldRow phase={phase} reduced={reduced}>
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
              simple
              headed={{
                project: section.section.kind === 'project',
                computer: namesComputer(section.section.kind, props.nameDesktop)
              }}
            />
          </View>
        </FoldRow>
      )
    },
    [actions, handlers, hostById, props.nameDesktop, styles, phaseOf, reduced]
  )

  const groupsShown = Math.min(GROUPS_PER_PAGE, listWindow.groupsRemaining)
  const count = { count: groupsShown }
  const one = groupsShown === 1
  const groupsLabel = {
    none: undefined,
    status: undefined,
    'pull-request': undefined,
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
      <View style={[styles.cell, styles.groupsMore]}>
        <MorePager
          shown={groupsShown}
          remaining={listWindow.groupsRemaining}
          inset={HOME_ROW_TEXT_INSET}
          label={groupsLabel}
          onPress={actions.onShowMoreGroups}
        />
      </View>
    ) : undefined

  // Before Snoozed and Done, which end the list.
  const firstAside = listWindow.sections.find(({ section }) => isThreadPlaceSection(section))?.key
  const { onNewInProject } = props
  const renderSectionHeader = useCallback(
    ({ section }: { section: SectionListData<AgentListWindowItem, AgentListWindowSection> }) => (
      <>
        {section.key === firstAside ? groupsMore : null}
        {section.bare ? null : (
          <View style={styles.inset}>
            <AgentSectionHeading
              entry={section}
              host={section.section.hostId ? (hostById.get(section.section.hostId) ?? null) : null}
              nameDesktop={props.nameDesktop}
              first={section.key === firstKey}
              onNewInProject={onNewInProject}
              onToggle={
                section.disclosureKey
                  ? () => {
                      beginFold(section.key)
                      actions.onToggleSection(section)
                    }
                  : undefined
              }
            />
          </View>
        )}
      </>
    ),
    [
      actions,
      beginFold,
      firstAside,
      firstKey,
      groupsMore,
      hostById,
      onNewInProject,
      props.nameDesktop,
      styles
    ]
  )

  const { onClearDone } = props
  const renderSectionFooter = useCallback(
    ({ section }: { section: SectionListData<AgentListWindowItem, AgentListWindowSection> }) => {
      // Done's Clear ends the section, away from the heading's fold chevron.
      const clear = onClearDone && section.section.kind === 'done' && section.data.length > 0
      const footer =
        section.remaining === 0 && !clear && !section.extended ? null : (
          <View style={styles.cell}>
            {section.remaining > 0 ? (
              <MorePager
                remaining={section.remaining}
                inset={HOME_ROW_TEXT_INSET}
                onPress={() => actions.onShowMore(section.key, section.paged)}
              />
            ) : null}
            {section.extended ? (
              <MorePager
                fewer
                remaining={0}
                inset={HOME_ROW_TEXT_INSET}
                label={t('homeWorkspaces.simple.showFewer', 'Show fewer')}
                onPress={() => actions.onShowFewer(section.key)}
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
      return (
        <FoldFooter phase={phaseOf(section, 0)} reduced={reduced}>
          {footer}
        </FoldFooter>
      )
    },
    [actions, styles, onClearDone, t, phaseOf, reduced]
  )

  return (
    <AgentRowVisibilityContext value={viewability.store}>
      <Animated.SectionList<AgentListWindowItem, AgentListWindowSection>
        {...props.tabTitle?.scrollProps}
        {...viewability.listProps}
        {...props.holdProps}
        onScrollBeginDrag={() => {
          closeSwipedRow()
          props.holdProps.onScrollBeginDrag?.()
        }}
        sections={folds.sections}
        extraData={colorScheme}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        renderSectionHeader={renderSectionHeader}
        renderSectionFooter={renderSectionFooter}
        ListEmptyComponent={props.empty ?? undefined}
        ListHeaderComponent={props.header ?? undefined}
        ListFooterComponent={firstAside === undefined ? groupsMore : undefined}
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={5}
        // Avoid Android blanking clipped subviews inside a display:none tab pane on re-show.
        removeClippedSubviews={false}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        {...dragDismissesKeyboard()}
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
      <ListMoves data={searching ? undefined : folds.sections} />
    </AgentRowVisibilityContext>
  )
}

/** "Show 25 more" on the rows' text rail, with what is left trailing; 25 or fewer left reads "Show N more". */
function MorePager(props: {
  shown?: number
  remaining: number
  inset: number
  /** The groups' own words; rows read "Show N more". */
  label?: string
  fewer?: boolean
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const colors = useMobileColors()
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
        { paddingLeft: props.inset - HOME_ROW_TEXT_INSET + spacing.lg },
        pressed && homeListStyles.rowPressed
      ]}
    >
      <View style={styles.pagerLane}>
        {props.fewer ? (
          <ChevronUp size={16} color={colors.textMuted} />
        ) : props.remaining > 0 ? (
          <ChevronDown size={16} color={colors.textMuted} />
        ) : null}
      </View>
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
  onNewInProject?: (section: AgentListSection) => void
  onToggle?: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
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
    recent: t('agents.sections.recent', 'Recent'),
    failed: t('agents.sections.failed', 'Failed'),
    working: t('agents.sections.working', 'Working'),
    done: t('agents.sections.finished', 'Finished'),
    idle: t('agents.sections.idle', 'Idle'),
    search: t('agents.sections.results', 'Results'),
    snoozed: t('agents.sections.snoozed', 'Snoozed'),
    'thread-done': t('agents.sections.done', 'Done'),
    'pull-request':
      section.title === NO_PULL_REQUEST
        ? t('agents.sections.noPullRequest', 'No pull request')
        : prStateWord(section.title ?? '', t),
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
    : section.kind !== 'desktop' && namesComputer(section.kind, props.nameDesktop)
      ? desktop
      : undefined
  return (
    <MobileHomeSectionHeading
      title={titles[section.kind] ?? section.title ?? ''}
      // The red needs-you count is the one that matters; only what is folded away says how much it holds.
      count={isThreadPlaceSection(section) ? entry.total : undefined}
      flush
      prominent
      aside={aside}
      asideIcon={seen?.offline ? WifiOff : undefined}
      badge={entry.needsYou > 0 ? { count: entry.needsYou, label: needYou } : undefined}
      expanded={props.onToggle ? entry.open : undefined}
      onToggle={props.onToggle}
      action={
        props.onNewInProject && section.kind === 'project' && section.rows.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(
              'agents.sections.newThreadInProject',
              'New thread in {{project}}',
              {
                project: section.title ?? ''
              }
            )}
            hitSlop={6}
            onPress={(event) => {
              event.stopPropagation()
              props.onNewInProject?.(section)
            }}
            style={({ pressed }) => [styles.sectionAdd, pressed && styles.sectionAddPressed]}
          >
            <Plus size={16} color={colors.textSecondary} strokeWidth={2} />
          </Pressable>
        ) : undefined
      }
      first={props.first}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  inset: { paddingHorizontal: spacing.lg },
  cell: { backgroundColor: colors.groupedPage },
  groupsMore: { marginTop: spacing.lg },
  pager: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 44,
    paddingRight: spacing.lg
  },
  pagerLane: { width: LIST_LEADING_SLOT, alignItems: 'center', justifyContent: 'center' },
  pagerLabel: { ...type.rowSubtitle, flex: 1, color: colors.textSecondary },
  pagerRemaining: { ...type.meta, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  sectionAdd: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16
  },
  sectionAddPressed: { opacity: 0.55 }
}))
