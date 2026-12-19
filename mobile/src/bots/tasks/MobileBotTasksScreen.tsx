import { useMemo, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft, Ellipsis, ExternalLink, Inbox, Plus } from 'lucide-react-native'
import { BOT_ITEM_GROUP_IDS } from '../../../../src/shared/bots/bot-item-groups'
import { MobileNoMatchState, MobileStateView } from '../../components/feedback/MobileStateView'
import { TransientToast, useTransientToast } from '../../components/feedback/TransientToast'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { ActionSheetModal, type ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { PickerModal } from '../../components/sheets/PickerModal'
import { useConnectedHostPicker } from '../../host-catalog/selection/use-connected-host-picker'
import { useNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useOpenMobileTasks } from '../../tasks/use-open-mobile-tasks'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import { MobileBotItemRow } from '../items/MobileBotItemRow'
import { ItemGroup } from '../items/MobileBotItemsTab'
import { filterAndGroupBotTasks, type BotTasksStatusFilter } from './bot-tasks-filter'
import { MobileBotTasksDetailHost, type SelectedBotTaskItem } from './MobileBotTasksDetailHost'
import { MobileBotTasksFilterBar } from './MobileBotTasksFilterBar'
import { MobileNewBotTaskSheet } from './MobileNewBotTaskSheet'
import { useAllMobileBotTargets } from './use-all-mobile-bot-targets'
import { useMobileBotTasksItems } from './use-mobile-bot-tasks-items'

/**
 * Unified multi-machine Bot Tasks screen — the default Mobile `Tasks` destination.
 * Aggregates bot items across all paired and one-hop relayed machines, with search,
 * horizontally scrollable compact filter pills (zero wrapping on folded Duo), `+ New Task`,
 * inline detail/edit/reassign, and legacy external trackers behind the header `⋯` menu.
 */
export function MobileBotTasksScreen(): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const now = useNow(60_000, true)
  const { message, action, showToast } = useTransientToast()

  const { targets, machines, connectedHosts, loading: botsLoading } = useAllMobileBotTargets()
  const {
    entries,
    readers,
    loading: itemsLoading,
    anyFailed,
    reads,
    bumpReads,
    retryAll
  } = useMobileBotTasksItems({ targets, active: true })

  const [statusFilter, setStatusFilter] = useState<BotTasksStatusFilter>('all_open')
  const [botFilterKey, setBotFilterKey] = useState<string | null>(null)
  const [hostFilterKey, setHostFilterKey] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [botPickerOpen, setBotPickerOpen] = useState(false)
  const [machinePickerOpen, setMachinePickerOpen] = useState(false)
  const [selectedItem, setSelectedItem] = useState<SelectedBotTaskItem | null>(null)

  const openExternalTasks = useOpenMobileTasks()
  const externalTasksPicker = useConnectedHostPicker(connectedHosts)

  const { groups, visibleGroupIds, totalShown, needsYouCount } = useMemo(
    () =>
      filterAndGroupBotTasks({
        entries,
        criteria: {
          status: statusFilter,
          botKey: botFilterKey,
          hostKey: hostFilterKey,
          query: searchQuery
        },
        now
      }),
    [entries, statusFilter, botFilterKey, hostFilterKey, searchQuery, now]
  )

  const showMachineBadges = machines.length > 1
  const selectedBotTarget = useMemo(
    () => (botFilterKey ? (targets.find((target) => target.key === botFilterKey) ?? null) : null),
    [targets, botFilterKey]
  )
  const selectedMachine = useMemo(
    () => (hostFilterKey ? (machines.find((m) => m.hostKey === hostFilterKey) ?? null) : null),
    [machines, hostFilterKey]
  )

  const hasFiltersActive =
    statusFilter !== 'all_open' ||
    botFilterKey !== null ||
    hostFilterKey !== null ||
    searchQuery.trim().length > 0

  const clearAllFilters = () => {
    setStatusFilter('all_open')
    setBotFilterKey(null)
    setHostFilterKey(null)
    setSearchQuery('')
  }

  const headerMenuActions: ActionSheetAction[] = [
    {
      id: 'external-trackers',
      label: t('bots.tasks.externalTrackers', 'External trackers…'),
      icon: ExternalLink,
      closeBeforePress: true,
      disabled: connectedHosts.length === 0,
      onPress: () => {
        externalTasksPicker.pickHost((hostId) => openExternalTasks(hostId))
      }
    }
  ]

  const botFilterActions: ActionSheetAction[] = [
    {
      id: 'all-bots',
      label: t('bots.tasks.filter.allBots', 'All bots'),
      checked: botFilterKey === null,
      onPress: () => setBotFilterKey(null)
    },
    ...targets.map((target) => ({
      id: target.key,
      label: showMachineBadges ? `${target.bot.name} · ${target.hostName}` : target.bot.name,
      checked: botFilterKey === target.key,
      onPress: () => setBotFilterKey(target.key)
    }))
  ]

  const machineFilterActions: ActionSheetAction[] = [
    {
      id: 'all-machines',
      label: t('bots.tasks.filter.allMachines', 'All machines'),
      checked: hostFilterKey === null,
      onPress: () => setHostFilterKey(null)
    },
    ...machines.map((machine) => ({
      id: machine.hostKey,
      label: machine.online
        ? machine.hostName
        : `${machine.hostName} (${t('bots.tasks.offline', 'Offline')})`,
      checked: hostFilterKey === machine.hostKey,
      onPress: () => setHostFilterKey(machine.hostKey)
    }))
  ]

  const isLoading = botsLoading || itemsLoading

  const resolvedSelectedItem = useMemo<SelectedBotTaskItem | null>(() => {
    if (!selectedItem) {
      return null
    }
    const liveTarget = targets.find((target) => target.key === selectedItem.target.key)
    return liveTarget ? { target: liveTarget, uid: selectedItem.uid } : selectedItem
  }, [selectedItem, targets])

  return (
    <View testID="mobile-bot-tasks-screen" style={[styles.screen, { paddingTop: insets.top }]}>
      {readers}

      {resolvedSelectedItem ? (
        <View style={[styles.detailWrap, { paddingBottom: insets.bottom }]}>
          <MobileBotTasksDetailHost
            selected={resolvedSelectedItem}
            allBotTargets={targets}
            showMachineBadge={showMachineBadges}
            reads={reads}
            onBack={() => setSelectedItem(null)}
            onItemMutated={bumpReads}
            onItemMovedAcrossHosts={(createdItem, target) => {
              bumpReads()
              setSelectedItem({ target, uid: createdItem.uid })
            }}
            showToast={showToast}
          />
        </View>
      ) : (
        <>
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <NavBarButton
                icon={ChevronLeft}
                accessibilityLabel={t('common.back', 'Back')}
                onPress={() => router.back()}
              />
              <Text style={styles.headerTitle} numberOfLines={1}>
                {t('home.tabs.tasks', 'Tasks')}
              </Text>
            </View>
            <View style={styles.headerRight}>
              <NavBarButton
                icon={Plus}
                accessibilityLabel={t('bots.tasks.newTask', 'New task')}
                disabled={targets.length === 0}
                onPress={() => setNewTaskOpen(true)}
              />
              <NavBarButton
                icon={Ellipsis}
                accessibilityLabel={t('common.more', 'More')}
                onPress={() => setMenuOpen(true)}
              />
            </View>
          </View>

          <MobileBotTasksFilterBar
            searchQuery={searchQuery}
            onChangeSearch={setSearchQuery}
            statusFilter={statusFilter}
            onSelectStatus={setStatusFilter}
            needsYouCount={needsYouCount}
            showBotPill={targets.length > 1}
            selectedBotName={selectedBotTarget?.bot.name ?? null}
            onOpenBotPicker={() => setBotPickerOpen(true)}
            showMachinePill={machines.length > 1}
            selectedMachineName={selectedMachine?.hostName ?? null}
            onOpenMachinePicker={() => setMachinePickerOpen(true)}
          />

          <ScrollView
            style={styles.list}
            contentContainerStyle={[
              styles.listContent,
              { paddingBottom: Math.max(insets.bottom, spacing.lg) + spacing.lg }
            ]}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {isLoading ? (
              <MobileStateView loading title={t('bots.tasks.loading', 'Loading bot tasks…')} />
            ) : connectedHosts.length === 0 && targets.length === 0 ? (
              <MobileStateView
                icon={Inbox}
                title={t('bots.tasks.noComputersTitle', 'No connected computers')}
                message={t(
                  'bots.tasks.noComputersBody',
                  'Connect a paired computer to view and create bot tasks.'
                )}
              />
            ) : totalShown === 0 ? (
              anyFailed && !hasFiltersActive ? (
                <MobileStateView
                  icon={Inbox}
                  title={t('bots.tasks.loadFailedTitle', 'Couldn’t load bot tasks')}
                  message={t(
                    'bots.tasks.loadFailedBody',
                    'One or more computers couldn’t be reached.'
                  )}
                  action={{
                    label: t('common.retry', 'Retry'),
                    onPress: retryAll
                  }}
                />
              ) : hasFiltersActive ? (
                <MobileNoMatchState
                  message={t('bots.tasks.noMatchTitle', 'No matching tasks')}
                  onClear={clearAllFilters}
                />
              ) : (
                <MobileStateView
                  icon={Inbox}
                  title={t('bots.tasks.emptyTitle', 'No open bot tasks')}
                  message={t(
                    'bots.tasks.emptyBody',
                    'Tap + to create a task and assign it to any bot.'
                  )}
                  action={
                    targets.length > 0
                      ? {
                          label: t('bots.tasks.newTask', 'New task'),
                          onPress: () => setNewTaskOpen(true)
                        }
                      : undefined
                  }
                />
              )
            ) : (
              BOT_ITEM_GROUP_IDS.filter(
                (id) => visibleGroupIds.includes(id) && groups[id].length > 0
              ).map((id) => {
                const rows = groups[id]
                const entryByUid = new Map(rows.map((row) => [row.compositeKey, row]))
                const syntheticItems = rows.map((row) => ({ ...row.item, uid: row.compositeKey }))
                return (
                  <ItemGroup
                    key={id}
                    id={id}
                    items={syntheticItems}
                    total={rows.length}
                    onMoreClosed={null}
                    onCancelAll={null}
                    isUnseen={(synthetic) => entryByUid.get(synthetic.uid)?.unseen ?? false}
                    renderItem={(synthetic) => {
                      const row = entryByUid.get(synthetic.uid)
                      if (!row) {
                        return null
                      }
                      const { compositeKey, item, target, unseen } = row
                      return (
                        <MobileBotItemRow
                          key={compositeKey}
                          item={item}
                          stale={id === 'stale'}
                          snoozed={id === 'snoozed'}
                          unseen={unseen}
                          checked={null}
                          now={now}
                          disabled={false}
                          client={target.client}
                          owner={{
                            name: target.bot.name,
                            avatar: mobileBotAvatarSource(target.bot),
                            ...(showMachineBadges ? { source: target.hostName } : {})
                          }}
                          onPress={() => setSelectedItem({ target, uid: item.uid })}
                          onLongPress={() => setSelectedItem({ target, uid: item.uid })}
                        />
                      )
                    }}
                  />
                )
              })
            )}
          </ScrollView>
        </>
      )}

      <MobileNewBotTaskSheet
        visible={newTaskOpen}
        onClose={() => setNewTaskOpen(false)}
        targets={targets}
        initialBotKey={botFilterKey}
        onCreated={() => {
          retryAll()
        }}
        showToast={showToast}
      />

      <ActionSheetModal
        visible={menuOpen}
        title={t('home.tabs.tasks', 'Tasks')}
        actions={headerMenuActions}
        onClose={() => setMenuOpen(false)}
      />

      <ActionSheetModal
        visible={botPickerOpen}
        title={t('bots.tasks.filter.bot', 'Bot')}
        actions={botFilterActions}
        onClose={() => setBotPickerOpen(false)}
      />

      <ActionSheetModal
        visible={machinePickerOpen}
        title={t('bots.tasks.filter.machine', 'Machine')}
        actions={machineFilterActions}
        onClose={() => setMachinePickerOpen(false)}
      />

      <PickerModal
        title={t('home.listFooter.openTasksOn', 'Open Tasks on')}
        {...externalTasksPicker.pickerProps}
      />

      <TransientToast message={message} action={action} bottomInset={insets.bottom} />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  screen: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  detailWrap: {
    flex: 1,
    backgroundColor: colors.sheetSurface
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    gap: spacing.sm
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 1,
    minWidth: 0
  },
  headerTitle: {
    ...type.pageTitle,
    color: colors.textPrimary,
    flexShrink: 1
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 0
  },
  list: {
    flex: 1
  },
  listContent: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.xs,
    gap: spacing.md
  }
}))
