import { Bot, Plus, Users } from 'lucide-react-native'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Animated as ScrollAnimated, View } from 'react-native'
import type { HostInstance } from 'react-native'
import { MobileBotsListEnd } from '../../bots/MobileBotsSectionHeader'
import { pairedHostIdOfBotsKey } from '../../bots/host-bots-read'
import { ListGroup } from '../../components/list/ListGroup'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { MobileNoMatchState } from '../../components/feedback/MobileStateView'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { layout, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { HomeBotRow, HomeBots, HomeBotsUnavailable } from '../bots/home-bot-rows'
import type { Translate } from '../../i18n/mobile-i18n'
import { homeBotRowsByComputer, spansComputers } from '../bots/MobileHomeBotRow'
import { useHomeNewGroup } from '../bots/use-home-new-group'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import {
  MobileSharedAgentRequestRows,
  useSharedAgentRequests
} from '../bots/MobileSharedAgentRequestRows'
import type { MobileHomeData } from '../use-mobile-home-data'
import {
  DEFAULT_HOME_BOTS_FILTER,
  filterHomeBotRows,
  homeBotsFilterCount,
  MobileHomeBotsBottomBar
} from './MobileHomeBotsBottomBar'
import { homeBotsColumnCount } from './home-bots-columns'
import { HomeBotsGroup, ReadableWidth } from './HomeBotsGroup'
import { MobileHomeTabEmpty } from './MobileHomeTabEmpty'
import {
  MobileHomeTabHeader,
  MobileHomeTabTitle,
  useMobileHomeTabTitle
} from './MobileHomeTabHeader'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** Every bot on every paired computer and the servers they relay, needs-you first. */
export function MobileHomeBotsTab(props: {
  data: MobileHomeData
  bottomInset: number
  /** The tab is showing; a hidden tab keeps its list but drops its bar. */
  active: boolean
  /** What the bar and keyboard cover, for Home's toasts. */
  onBarHeightChange: (height: number) => void
  /** Absent when no connected computer takes a new bot. */
  onNewBot?: () => void
  onOpenBot: (row: HomeBotRow, paneKey?: string) => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { isWideLayout, width } = useResponsiveLayout()
  const { data } = props
  const tabTitle = useMobileHomeTabTitle()
  const title = t('home.tabs.bots', 'Bots')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState(DEFAULT_HOME_BOTS_FILTER)
  const [barHeight, setBarHeight] = useState(0)
  const [menuOpen, setMenuOpen] = useState(false)
  const newRef = useRef<HostInstance>(null)
  const { onBarHeightChange } = props
  const onBarHeight = useCallback(
    (height: number) => {
      setBarHeight(height)
      onBarHeightChange(height)
    },
    [onBarHeightChange]
  )
  const { allClients } = data
  const clientOf = useCallback(
    (hostId: string) => allClients.find((entry) => entry.hostId === hostId)?.client ?? null,
    [allClients]
  )
  const newGroup = useHomeNewGroup({
    hosts: data.sortedHosts,
    bots: data.bots,
    hostStates: data.hostStates,
    clientOf,
    router: data.router,
    active: props.active
  })
  const newActions: ActionSheetAction[] = [
    ...(props.onNewBot
      ? [
          {
            id: 'new-bot',
            label: t('bots.section.newBot', 'New bot'),
            icon: Bot,
            closeBeforePress: true,
            onPress: props.onNewBot
          }
        ]
      : []),
    ...(newGroup.available
      ? [
          {
            id: 'new-group',
            label: t('bots.groups.newGroup', 'New group'),
            icon: Users,
            closeBeforePress: true,
            onPress: newGroup.start
          }
        ]
      : [])
  ]
  // Home has no manual order, so Reorder… stays on the computer's page.
  const header = (
    <MobileHomeTabHeader
      title={title}
      tabTitle={tabTitle}
      trailing={
        newActions.length > 0 ? (
          <NavBarButton
            ref={newRef}
            icon={Plus}
            accessibilityLabel={
              newActions.length === 1 ? newActions[0].label : t('home.bots.new', 'New bot or group')
            }
            active={menuOpen}
            // With one choice, + opens it straight away instead of a one-row menu.
            onPress={newActions.length === 1 ? newActions[0].onPress : () => setMenuOpen(true)}
          />
        ) : undefined
      }
    />
  )
  const chrome = (
    <>
      <PullDownMenu
        visible={menuOpen}
        anchorRef={newRef}
        groups={[newActions]}
        onClose={() => setMenuOpen(false)}
      />
      {newGroup.sheets}
    </>
  )
  const pageTitle = <MobileHomeTabTitle title={title} tabTitle={tabTitle} />
  const hostIds = useMemo(() => data.hostCatalog.map((host) => host.id), [data.hostCatalog])
  const requests = useSharedAgentRequests(hostIds)
  const listed = requests.length > 0
  const notice = useMemo(() => homeBotsNotice(data.bots, t, listed), [data.bots, t, listed])
  const { rows } = data.bots
  const listedRows = useWhileActive(rows, props.active)
  const shown = useMemo(
    () => filterHomeBotRows(listedRows, query, filter),
    [listedRows, query, filter]
  )
  const computers = useMemo(() => homeBotRowsByComputer(shown), [shown])
  // Grouping follows every listed bot, not the matches, so typing never swaps the rows' wrappers.
  const grouped = useMemo(() => spansComputers(listedRows), [listedRows])
  const searchable = props.active && rows.length > 0
  // Without its bar (no bots, or another tab), the tab covers nothing above the tab bar.
  useEffect(() => {
    if (!searchable) {
      onBarHeight(0)
    }
  }, [searchable, onBarHeight])
  if (!data.hostCatalogLoaded) {
    return (
      <>
        {header}
        {pageTitle}
      </>
    )
  }
  if (data.hostCatalog.length === 0) {
    return (
      <>
        {header}
        {pageTitle}
        <MobileHomeTabEmpty
          icon={Bot}
          title={t('home.bots.noBotsTitle', 'No bots yet')}
          message={t('home.bots.pairComputer', 'Pair a computer to see its bots here.')}
        />
      </>
    )
  }
  const narrowed = query.trim() !== '' || homeBotsFilterCount(filter) > 0
  const listStyle = { paddingBottom: searchable ? barHeight + spacing.sm : props.bottomInset }
  const columns = isWideLayout ? homeBotsColumnCount(width) : undefined
  return (
    <>
      {header}
      {notice.kind === 'empty' ? (
        <>
          {pageTitle}
          <MobileHomeTabEmpty icon={Bot} title={notice.title} message={notice.message} />
        </>
      ) : notice.kind === 'update' && notice.entries.length === 1 && notice.entries[0] ? (
        <>
          {pageTitle}
          <HostUpdateNotice
            variant="screen"
            feature={t('home.bots.needsNewerOrca', 'Bots need a newer version.')}
            {...homeBotsUpdateTarget(notice.entries[0])}
            bottomInset={props.bottomInset}
          />
        </>
      ) : notice.kind === 'update' ? (
        <ScrollAnimated.ScrollView {...tabTitle.scrollProps} contentContainerStyle={listStyle}>
          {pageTitle}
          <View style={styles.content}>
            <ReadableWidth>
              <HomeBotsUpdateRows entries={notice.entries} />
            </ReadableWidth>
          </View>
        </ScrollAnimated.ScrollView>
      ) : (
        <ScrollAnimated.ScrollView
          {...tabTitle.scrollProps}
          contentContainerStyle={listStyle}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          {pageTitle}
          <View style={styles.content}>
            <ReadableWidth>
              <MobileSharedAgentRequestRows requests={requests} />
            </ReadableWidth>
            {shown.length === 0 && narrowed ? (
              <ReadableWidth centered>
                <MobileNoMatchState
                  onClear={() => {
                    setQuery('')
                    setFilter(DEFAULT_HOME_BOTS_FILTER)
                  }}
                  clearLabel={
                    homeBotsFilterCount(filter) > 0
                      ? t('home.bots.clearSearchAndFilters', 'Clear search and filters')
                      : undefined
                  }
                />
              </ReadableWidth>
            ) : grouped ? (
              computers.map((computer, index) => (
                <View key={computer.placeKey}>
                  <MobileHomeSectionHeading
                    title={computer.label}
                    count={computer.rows.length}
                    first={index === 0}
                  />
                  <HomeBotsGroup rows={computer.rows} columns={columns} onOpen={props.onOpenBot} />
                </View>
              ))
            ) : shown.length > 0 ? (
              <HomeBotsGroup
                rows={shown}
                columns={columns}
                style={styles.onlyGroup}
                onOpen={props.onOpenBot}
              />
            ) : null}
            {narrowed ? null : notice.kind === 'waiting' ? (
              <View style={styles.connecting}>
                <ActivityIndicator size="small" color={colors.textSecondary} />
              </View>
            ) : (
              <ReadableWidth>
                {notice.lines.length > 0 ? (
                  <MobileBotsListEnd lines={notice.lines} underRows={rows.length > 0} />
                ) : null}
                {notice.updates.length > 0 ? <HomeBotsUpdateRows entries={notice.updates} /> : null}
              </ReadableWidth>
            )}
          </View>
        </ScrollAnimated.ScrollView>
      )}
      {searchable ? (
        <MobileHomeBotsBottomBar
          query={query}
          onQueryChange={setQuery}
          filter={filter}
          onFilterChange={setFilter}
          onCoveredHeightChange={onBarHeight}
        />
      ) : null}
      {chrome}
    </>
  )
}

/** `value` while `active`; hidden, the last shown one, so a hidden tab's search and grouping stay idle. */
function useWhileActive<T>(value: T, active: boolean): T {
  const [kept, setKept] = useState(value)
  if (active && kept !== value) {
    setKept(value)
  }
  return active ? value : kept
}

type HomeBotsNotice =
  | { kind: 'waiting' }
  | { kind: 'empty'; title: string; message: string }
  /** Every computer is too old to list bots: the update notice for each. */
  | { kind: 'update'; entries: readonly HomeBotsUnavailable[] }
  | {
      kind: 'lines'
      lines: { key: string; text: string }[]
      /** Computers too old to list bots, each shown as the update notice under the rows. */
      updates: readonly HomeBotsUnavailable[]
    }

/** What the tab says beside its rows: a wait for a first answer, one empty state when every computer
 *  is too old or switched off, else a quiet line per computer it can't list. */
export function homeBotsNotice(
  bots: Pick<HomeBots, 'rows' | 'unavailable' | 'listable' | 'awaiting'>,
  t: Translate,
  /** Shares offered to this account list above the rows, so the list isn't empty. */
  requests = false
): HomeBotsNotice {
  const empty = bots.rows.length === 0 && !requests
  if (empty && bots.awaiting) {
    return { kind: 'waiting' }
  }
  const reasons = bots.unavailable
  const only = reasons[0]?.reason
  if (
    empty &&
    !bots.listable &&
    (only === 'update' || only === 'off') &&
    reasons.every((entry) => entry.reason === only)
  ) {
    return emptyNotice(only, reasons, t)
  }
  const lines = [
    ...(empty ? [{ key: 'no-bots', text: t('bots.list.noBotsYet', 'No bots yet.') }] : []),
    ...reasons
      .filter((entry): entry is QuietReason => entry.reason !== 'update')
      .map((entry) => ({ key: `${entry.reason}:${entry.key}`, text: endLine(entry, t) }))
  ]
  const updates = distinct(reasons.filter((entry) => entry.reason === 'update'))
  return { kind: 'lines', lines, updates }
}

// Two computers that share a name are still two; one computer listed twice is one.
function distinct(entries: readonly HomeBotsUnavailable[]): HomeBotsUnavailable[] {
  const seen = new Set<string>()
  return entries.filter((entry) => !seen.has(entry.key) && Boolean(seen.add(entry.key)))
}

/** The paired computer, with its Update; a server is named and its computer updates it. */
function homeBotsUpdateTarget(entry: HomeBotsUnavailable) {
  const hostId = pairedHostIdOfBotsKey(entry.key)
  return entry.desktopLabel === undefined && hostId
    ? { hostId, hostName: entry.label }
    : { serverName: entry.label }
}

function HomeBotsUpdateRows(props: { entries: readonly HomeBotsUnavailable[] }) {
  const t = useMobileTranslation()
  return (
    <ListGroup>
      {props.entries.map((entry) => (
        <HostUpdateNotice
          key={entry.key}
          variant="row"
          feature={t('home.bots.needsNewerOrca', 'Bots need a newer version.')}
          {...homeBotsUpdateTarget(entry)}
        />
      ))}
    </ListGroup>
  )
}

type QuietReason = HomeBotsUnavailable & { reason: 'off' | 'unreachable' }

function endLine(entry: QuietReason, t: Translate): string {
  const host = entry.label
  switch (entry.reason) {
    case 'off':
      return t('bots.list.offEnd', 'Bots are off on {{host}}.', { host })
    case 'unreachable':
      return t('bots.list.cantReach', 'Can’t reach {{host}}. Its bots show when it’s back.', {
        host
      })
  }
}

function emptyNotice(
  reason: 'update' | 'off',
  entries: readonly HomeBotsUnavailable[],
  t: Translate
): HomeBotsNotice {
  // Two computers that share a name are still two.
  const one = new Set(entries.map((entry) => entry.key)).size === 1 ? entries[0] : undefined
  if (reason === 'update') {
    return { kind: 'update', entries: distinct(entries) }
  }
  if (!one) {
    return {
      kind: 'empty',
      title: t('home.bots.offManyTitle', 'Bots are off on your computers'),
      message: t(
        'home.bots.offManyBody',
        'To turn them on, open Orca on each computer and go to Settings › Bots › Enable bots.'
      )
    }
  }
  return {
    kind: 'empty',
    title: t('bots.new.botsOffOn', 'Bots are off on {{host}}', { host: one.label }),
    // A server's switch is in its paired computer's Settings › Bots.
    message: one.desktopLabel
      ? t(
          'home.bots.offServerBody',
          'To turn them on, open Orca on {{desktop}} and go to Settings › Bots › Enable bots on {{host}}.',
          { desktop: one.desktopLabel, host: one.label }
        )
      : t(
          'home.bots.offOneBody',
          'To turn them on, open Orca on {{host}} and go to Settings › Bots › Enable bots.',
          { host: one.label }
        )
  }
}

const stylesSheet = themedStyleSheet(() => ({
  // Grouped like the Feed's Bots section: inset groups on the grey page.
  content: { paddingHorizontal: layout.screenInset },
  onlyGroup: { marginTop: spacing.sm },
  connecting: { alignItems: 'center', paddingVertical: spacing.xl, marginTop: 32 }
}))
