import { CalendarClock } from 'lucide-react-native'
import {
  useCallback,
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement
} from 'react'
import { Alert, Animated as ScrollAnimated, Platform, View, type ViewStyle } from 'react-native'
import { toAutomationOwnerPrecondition } from '../../../../src/shared/automations/ownership/automation-owner-precondition'
import {
  automationErrorMessage,
  automationOutcomeUnknownMessage
} from '../../automations/automation-error'
import { automationUpdateWrite } from '../../automations/automation-operations'
import type { MobileAutomationRow } from '../../automations/automation-reply-schema'
import { useAutomationCatalog } from '../../automations/use-automation-catalog'
import { useAutomationProjectNames } from '../../automations/use-automation-project-names'
import { automationsEmptyMessage, automationsEmptyTitle } from '../../automations/AutomationList'
import { describeLoadError } from '../../components/feedback/load-error-description'
import { MobileNoMatchState, MobileStateView } from '../../components/feedback/MobileStateView'
import { hostPickerOptions } from '../../host-catalog/selection/use-connected-host-picker'
import { useNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { HostCatalogEntry, HostProfile } from '../../host-catalog/host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { AutomationTabs } from '../../automations/AutomationControls'
import { MobileHomeAutomationRuns } from './MobileHomeAutomationRuns'
import {
  HomeAutomationListItemView,
  MobileHomeAutomationsBottomBar
} from './MobileHomeAutomationsList'
import { useHomeTabComputer } from './MobileHomeTabComputer'
import { useHomeTabHost } from './home-tab-host'
import {
  MobileHomeTabHeader,
  useMobileHomeTabTitle,
  type MobileHomeTabTitleState
} from './MobileHomeTabHeader'
import {
  buildHomeAutomationList,
  type HomeAutomationKind,
  type HomeAutomationListItem
} from './home-automation-list'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'

const UPDATE_OPTIONS = { failWhenDisconnected: true }
type AutomationCatalog = ReturnType<typeof useAutomationCatalog>

/** One desktop's automations, or its runs; each opens on its own page. */
export function MobileHomeAutomationsTab(props: {
  active?: boolean
  hosts: readonly HostProfile[]
  connectedHosts: readonly HostProfile[]
  hostCatalog: readonly HostCatalogEntry[]
  hostCatalogLoaded: boolean
  hostCatalogAuthoritative: boolean
  hostStates: Record<string, ConnectionState>
  bottomInset: number
  onOpenAutomation: (hostId: string, automationId: string, runId?: string) => void
  onNewAutomation: (hostId: string) => void
  onBarHeightChange: (height: number) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { host, loading, pick } = useHomeTabHost('automations', {
    hosts: props.hosts,
    preferred: props.connectedHosts,
    catalog: props.hostCatalog,
    catalogLoaded: props.hostCatalogLoaded,
    catalogAuthoritative: props.hostCatalogAuthoritative
  })
  const hostId = host?.id ?? null
  const { onOpenAutomation, onNewAutomation } = props
  const openAutomation = useCallback(
    (automationId: string, runId?: string) =>
      hostId ? onOpenAutomation(hostId, automationId, runId) : undefined,
    [hostId, onOpenAutomation]
  )
  const [showing, setShowing] = useState<'automations' | 'runs'>('automations')
  const createAutomation = useCallback(
    () => (hostId ? onNewAutomation(hostId) : undefined),
    [hostId, onNewAutomation]
  )
  const tabTitle = useMobileHomeTabTitle()
  const title = t('home.tabs.automations', 'Automations')
  const hostTitle = useHostDisplay(host).title
  const computerOptions = useMemo(() => hostPickerOptions(t, [...props.hosts]), [props.hosts, t])
  const { computer, picker } = useHomeTabComputer({
    label: hostTitle,
    state: host ? (props.hostStates[host.id] ?? 'disconnected') : null,
    pickerTitle: t('home.automationsTab.showFor', 'Show automations for'),
    options: computerOptions,
    selected: hostId ?? '',
    onPick: pick,
    chooseLabel: t('home.tabs.chooseComputer', '{{desktop}}, choose another computer', {
      desktop: hostTitle
    })
  })
  const width = isWideLayout && {
    maxWidth: contentMaxWidth,
    width: '100%' as const,
    alignSelf: 'center' as const
  }
  return (
    <>
      <MobileHomeTabHeader title={title} tabTitle={tabTitle} computer={host ? computer : null} />
      {host ? (
        <HostAutomations
          key={host.id}
          active={props.active !== false}
          host={host}
          state={props.hostStates[host.id]}
          tabTitle={tabTitle}
          showing={showing}
          header={<AutomationTabs selected={showing} onSelect={setShowing} disabled={false} />}
          width={width}
          onOpen={openAutomation}
          onCreate={createAutomation}
          onBarHeightChange={props.onBarHeightChange}
        />
      ) : (
        <ScrollAnimated.ScrollView
          {...tabTitle.scrollProps}
          contentContainerStyle={[{ paddingBottom: props.bottomInset }, width]}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.content}>
            {loading ? (
              <MobileStateView
                loading
                title={t('home.automationsTab.loading', 'Loading automations…')}
              />
            ) : (
              <AutomationsEmpty
                title={t('home.automationsTab.emptyTitle', 'Schedule agent work')}
                message={t(
                  'home.automationsTab.pairComputer',
                  'Pair a computer to view and run automations.'
                )}
              />
            )}
          </View>
        </ScrollAnimated.ScrollView>
      )}
      {picker}
    </>
  )
}

function HostAutomations(props: {
  active: boolean
  host: HostProfile
  state: ConnectionState | undefined
  showing: 'automations' | 'runs'
  tabTitle: MobileHomeTabTitleState
  header: ReactElement
  width: false | ViewStyle
  onOpen: (automationId: string, runId?: string) => void
  onCreate: () => void
  onBarHeightChange: (height: number) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const desktop = useHostDisplay(props.host).title
  const { client } = useHostClient(props.host.id, { passive: true })
  const catalog = useAutomationCatalog(props.host.id, client)
  const enabled = useOptimisticEnabled(catalog)
  const now = useNow(60_000, props.active && props.showing === 'automations')
  const projectName = useAutomationProjectNames(props.host.id, client, true, props.active)
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [kind, setKind] = useState<HomeAutomationKind>('all')
  const [doneOpen, setDoneOpen] = useState(false)
  const [barHeight, setBarHeight] = useState(0)
  const { onBarHeightChange } = props
  const onBarHeight = useCallback(
    (height: number) => {
      setBarHeight(height)
      onBarHeightChange(height)
    },
    [onBarHeightChange]
  )
  const showingRuns = props.showing === 'runs'
  const showBar = props.active && !showingRuns && catalog.rows.length > 0
  const items = useMemo(
    () =>
      buildHomeAutomationList(catalog.rows, {
        query: deferredQuery,
        kind,
        doneOpen,
        now,
        projectName
      }),
    [catalog.rows, deferredQuery, kind, doneOpen, now, projectName]
  )
  const searching = deferredQuery.trim() !== ''
  const toggleDone = useCallback(() => setDoneOpen((open) => !open), [])
  const { valueOf, toggle } = enabled
  const renderItem = useCallback(
    ({ item }: { item: HomeAutomationListItem }) => (
      <HomeAutomationListItemView
        item={item}
        now={now}
        doneOpen={doneOpen}
        searching={searching}
        onToggleDone={toggleDone}
        project={projectName}
        enabled={valueOf}
        disabled={!catalog.connected || catalog.busy}
        onToggle={toggle}
        onOpen={props.onOpen}
      />
    ),
    [
      catalog.busy,
      catalog.connected,
      doneOpen,
      now,
      projectName,
      props.onOpen,
      searching,
      toggle,
      toggleDone,
      valueOf
    ]
  )
  const emptyTitle = t('home.automationsTab.emptyTitle', 'Schedule agent work')
  // Both sides say the same while the desktop is away; Runs would otherwise claim it has none.
  const offlineState =
    props.state === 'connected' ? null : (
      <AutomationsEmpty
        title={emptyTitle}
        message={t(
          'home.automationsTab.connectDesktop',
          'Connect {{desktop}} to view and run automations.',
          { desktop }
        )}
      />
    )
  const emptyState = () => {
    if (!catalog.loaded) {
      if (catalog.error) {
        // The catalog reports an old desktop's missing automation methods with this sentence.
        return catalog.hostOutdated ? (
          <HostUpdateNotice
            hostId={props.host.id}
            hostName={desktop}
            variant="screen"
            feature={t('home.automationsTab.needsNewerOrca', 'Automations need a newer version.')}
          />
        ) : (
          <AutomationsEmpty
            title={emptyTitle}
            message={describeLoadError(catalog.error, t).message}
          />
        )
      }
      if (offlineState) {
        return offlineState
      }
      return (
        <MobileStateView loading title={t('home.automationsTab.loading', 'Loading automations…')} />
      )
    }
    return catalog.rows.length === 0 ? (
      // No bar to search, so the state carries the way to start.
      <MobileStateView
        icon={CalendarClock}
        title={automationsEmptyTitle(t)}
        message={automationsEmptyMessage(t)}
        action={
          catalog.connected
            ? {
                label: t('home.automationsTab.newAutomation', 'New automation'),
                onPress: props.onCreate
              }
            : null
        }
      />
    ) : (
      <MobileNoMatchState />
    )
  }
  if (showingRuns) {
    return (
      <MobileHomeAutomationRuns
        active={props.active}
        client={client}
        catalog={catalog}
        tabTitle={props.tabTitle}
        header={props.header}
        width={props.width}
        offline={offlineState}
        onOpen={props.onOpen}
        onBarHeightChange={onBarHeightChange}
      />
    )
  }
  return (
    <>
      <ScrollAnimated.FlatList
        {...props.tabTitle.scrollProps}
        data={catalog.loaded ? items : []}
        keyExtractor={itemKey}
        renderItem={renderItem}
        ListHeaderComponent={props.header}
        ListEmptyComponent={<View style={styles.content}>{emptyState()}</View>}
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={5}
        // Avoid Android blanking clipped subviews inside a display:none tab pane on re-show.
        removeClippedSubviews={false}
        contentContainerStyle={[{ paddingBottom: barHeight + spacing.sm }, props.width]}
        keyboardShouldPersistTaps="handled"
        // RN Web dismisses on-drag for any scroll, including one caused by narrowing search.
        keyboardDismissMode={Platform.OS === 'web' ? 'none' : 'on-drag'}
        showsVerticalScrollIndicator={false}
      />
      {showBar ? (
        <MobileHomeAutomationsBottomBar
          query={query}
          onQueryChange={setQuery}
          kind={kind}
          onKindChange={setKind}
          onCoveredHeightChange={onBarHeight}
          onCreate={catalog.connected ? props.onCreate : undefined}
        />
      ) : null}
    </>
  )
}

const itemKey = (item: HomeAutomationListItem) => item.key

// The switch shows the requested value until the host answers; a refused write falls back to the host's.
function useOptimisticEnabled(catalog: AutomationCatalog) {
  const t = useMobileTranslation()
  const [requested, setRequested] = useState<ReadonlyMap<string, boolean>>(new Map())
  async function toggle(row: MobileAutomationRow, value: boolean) {
    const id = row.automation.id
    setRequested((previous) => new Map(previous).set(id, value))
    const outcome: { attempted: boolean; saved: boolean; failure: unknown } = {
      attempted: false,
      saved: false,
      failure: null
    }
    await catalog.perform(
      async (client) => {
        outcome.attempted = true
        try {
          return automationUpdateWrite.interpret(
            await automationUpdateWrite.request(
              client,
              {
                id,
                updates: { enabled: value },
                expectedOwner: toAutomationOwnerPrecondition(row.item.selector)
              },
              UPDATE_OPTIONS
            )
          )
        } catch (failure) {
          outcome.failure = failure
          throw failure
        }
      },
      ({ automation }) => {
        outcome.saved = true
        catalog.setRows((previous) =>
          previous.map((entry) => (entry.automation.id === id ? { ...entry, automation } : entry))
        )
      }
    )
    setRequested((previous) => {
      const next = new Map(previous)
      next.delete(id)
      return next
    })
    if (outcome.attempted && !outcome.saved) {
      // The alert carries the failure, so the catalog need not keep it.
      catalog.setError(null)
      Alert.alert(
        t('home.automationsTab.toggleFailed', 'Couldn’t update {{name}}', {
          name: row.automation.name
        }),
        outcome.failure === null
          ? automationOutcomeUnknownMessage(t)
          : automationErrorMessage(outcome.failure, t)
      )
    }
  }
  const toggleRef = useRef(toggle)
  useLayoutEffect(() => {
    toggleRef.current = toggle
  })
  const stableToggle = useCallback((row: MobileAutomationRow, value: boolean) => {
    void toggleRef.current(row, value)
  }, [])
  const valueOf = useCallback(
    (row: MobileAutomationRow) => requested.get(row.automation.id) ?? row.automation.enabled,
    [requested]
  )
  return { valueOf, toggle: stableToggle }
}

function AutomationsEmpty(props: { title: string; message: string }) {
  return <MobileStateView icon={CalendarClock} title={props.title} message={props.message} />
}

const stylesSheet = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.lg }
}))
