import { ChevronDown, FolderCog, FolderKanban, GitBranch, Plus, Users } from 'lucide-react-native'
import { Fragment, useCallback, useMemo, useRef, useState } from 'react'
import { Animated as ScrollAnimated, Pressable, Text, View, type HostInstance } from 'react-native'
import type { AgentListRowHandlers } from '../../agents/agent-row-swipe-actions'
import { MobileBotFaceIcon } from '../../components/icons/MobileBotFaceIcon'
import { SectionHeader } from '../../components/list/ListGroup'
import { Presence } from '../../components/motion/AutoHeight'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { ForceReconnect } from '../../transport/connection/rpc-client-context-contract'
import {
  arrangeBotsInFolderOrder,
  indexAllWorkersByBotKey,
  type OrderedBotFolderEntry
} from '../bots/home-bot-buckets'
import type { HomeBotRow } from '../bots/home-bot-rows'
import { resolveEffectiveBotFolders, useHomeLocalFolders } from '../bots/home-local-folders'
import { MobileBotWorkerSubRow } from '../bots/MobileBotWorkerSubRow'
import { sameNameKeys } from '../bots/MobileHomeBotRow'
import { MobileHomeCompactBotRow } from '../bots/MobileHomeCompactBotRow'
import { MobileLocalFolderManagerSheet } from '../bots/MobileLocalFolderManagerSheet'
import { useHomeBotPins } from '../bots/use-home-bot-pins'
import { useHomeNewGroup } from '../bots/use-home-new-group'
import type { MobileHomeData } from '../use-mobile-home-data'
import { useHomeBotsGate } from './MobileHomeBotsGate'
import { MobileHomeTabEmpty } from './MobileHomeTabEmpty'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from './MobileHomeTabHeader'
import { useWhileActive } from './use-while-active'

/**
 * Folders tab:
 * - Preserves host folder and member order (Pinned -> collapsible folders -> Ungrouped).
 * - Uses flush-left MobileBotRowView rows (long-press to pin, timestamp flush right).
 * - Bots with child workers render a compact branch badge via titleMark that expands
 *   continuous rounded SVG worker sub-rows.
 * - Includes a pure local folder manager sheet as a fallback when host folders aren't mirrored.
 */
export function MobileHomeFoldersTab(props: {
  data: MobileHomeData
  agentHandlers: AgentListRowHandlers
  bottomInset: number
  active: boolean
  onPairDesktop: () => void
  onReconnect: ForceReconnect
  onOpenFeed: () => void
  onNewBot?: () => void
  onOpenBot: (row: HomeBotRow, paneKey?: string) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const tabTitle = useMobileHomeTabTitle()
  const { data, agentHandlers, active, onOpenBot } = props
  const [menuOpen, setMenuOpen] = useState(false)
  const [managerOpen, setManagerOpen] = useState(false)
  const newRef = useRef<HostInstance>(null)
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const [expandedBots, setExpandedBots] = useState<ReadonlySet<string>>(() => new Set())

  const setFolded = useCallback((id: string, folded: boolean) => {
    setFolds((prev) => new Map(prev).set(id, folded))
  }, [])

  const toggleBotWorkers = useCallback((botKey: string) => {
    setExpandedBots((prev) => {
      const next = new Set(prev)
      if (next.has(botKey)) {
        next.delete(botKey)
      } else {
        next.add(botKey)
      }
      return next
    })
  }, [])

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
    active
  })

  const newActions: ActionSheetAction[] = [
    ...(props.onNewBot
      ? [
          {
            id: 'new-bot',
            label: t('bots.section.newBot', 'New bot'),
            icon: MobileBotFaceIcon,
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

  const listedRows = useWhileActive(data.bots.rows, active)
  const folderSource = useWhileActive(data.bots.folderSource, active)
  const askingBotIds = useWhileActive(data.needsYou.askingBotIds, active)
  const agentList = useWhileActive(data.agentList, active)
  const localFoldersConfig = useHomeLocalFolders()

  const effectiveFolders = useMemo(
    () => resolveEffectiveBotFolders({ localConfig: localFoldersConfig, folderSource }),
    [localFoldersConfig, folderSource]
  )
  const activeFolders = effectiveFolders.folders

  const { titles, places, pinsFolded, onFoldPins, onPin, overlay } = useHomeBotPins(
    listedRows,
    folderSource,
    0,
    null,
    {
      onOpenBot: props.onOpenBot,
      clientOf: (pairedHostId) =>
        data.allClients.find((entry) => entry.hostId === pairedHostId)?.client ?? null
    },
    activeFolders
  )

  const arranged = useMemo(
    () =>
      arrangeBotsInFolderOrder({
        listedRows,
        folders: activeFolders,
        places,
        titles,
        askingBotIds
      }),
    [listedRows, activeFolders, places, titles, askingBotIds]
  )

  const workersByBotKey = useMemo(
    () =>
      indexAllWorkersByBotKey({
        botRows: listedRows,
        agentList,
        routes: folderSource.routes
      }),
    [listedRows, agentList, folderSource.routes]
  )

  const named = useMemo(() => sameNameKeys(listedRows), [listedRows])

  const header = (
    <MobileHomeTabHeader
      title={t('home.tabs.folders', 'Folders')}
      tabTitle={tabTitle}
      trailing={
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('home.localFolders.manageTitle', 'Manage folders')}
            testID="manage-folders-button"
            onPress={() => setManagerOpen(true)}
            style={({ pressed }) => [styles.manageBtn, pressed && styles.manageBtnPressed]}
          >
            <FolderCog size={15} color={colors.textPrimary} />
            <Text style={styles.manageBtnLabel}>{t('home.folders.manageButton', 'Manage')}</Text>
          </Pressable>
          {newActions.length > 0 ? (
            <NavBarButton
              ref={newRef}
              icon={Plus}
              accessibilityLabel={
                newActions.length === 1
                  ? newActions[0].label
                  : t('home.bots.new', 'New bot or group')
              }
              active={menuOpen}
              onPress={newActions.length === 1 ? newActions[0].onPress : () => setMenuOpen(true)}
            />
          ) : null}
        </>
      }
    />
  )

  // Locked at a stable Fragment slot so gate transitions never unmount the sheet.
  const managerSheet = (
    <MobileLocalFolderManagerSheet
      visible={managerOpen}
      listedRows={folderSource.rows}
      onClose={() => setManagerOpen(false)}
    />
  )

  const gate = useHomeBotsGate({
    data,
    icon: FolderKanban,
    tabTitle,
    bottomInset: props.bottomInset,
    onPairDesktop: props.onPairDesktop,
    onReconnect: props.onReconnect,
    onOpenFeed: props.onOpenFeed
  })

  const renderBotWithWorkers = (row: HomeBotRow) => {
    const workers = workersByBotKey.get(row.key)
    const workerCount = workers?.length ?? 0
    const isExpanded = workerCount > 0 && expandedBots.has(row.key)
    const workersLabel =
      workerCount > 0
        ? t('agents.list.workers', '{{count}} workers', {
            count: workerCount,
            defaultValue_one: '{{count}} worker'
          })
        : null
    const workerToggleLabel =
      workersLabel !== null
        ? isExpanded
          ? t('agents.list.hideWorkers', 'Hide {{workers}}', { workers: workersLabel })
          : t('agents.list.showWorkers', 'Show {{workers}}', { workers: workersLabel })
        : null
    const titleMarkExtra =
      workerToggleLabel !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={workerToggleLabel}
          accessibilityState={{ expanded: isExpanded }}
          hitSlop={8}
          onPress={(e) => {
            e.stopPropagation()
            toggleBotWorkers(row.key)
          }}
          style={({ pressed }) => [styles.workerBadge, pressed && styles.workerBadgePressed]}
        >
          <GitBranch size={11} color={colors.textMuted} strokeWidth={2} />
          <Text style={styles.workerBadgeCount}>{workerCount}</Text>
          <View style={isExpanded ? styles.workerChevronOpen : undefined}>
            <ChevronDown size={11} color={colors.textMuted} strokeWidth={2} />
          </View>
        </Pressable>
      ) : null

    return (
      <Fragment key={row.key}>
        <MobileHomeCompactBotRow
          row={row}
          askingBotIds={askingBotIds}
          nameComputer={named.has(row.key)}
          place={places.get(row.key)}
          onPin={onPin}
          onOpen={onOpenBot}
          titleMarkExtra={titleMarkExtra}
          accessibilityAction={
            workerToggleLabel !== null
              ? {
                  label: workerToggleLabel,
                  run: () => toggleBotWorkers(row.key),
                  expanded: isExpanded
                }
              : undefined
          }
        />
        {isExpanded && workers
          ? workers.map((item, index) => (
              <MobileBotWorkerSubRow
                key={item.key}
                worker={item.worker}
                displayName={item.displayName}
                isFirst={index === 0}
                isLast={index === workers.length - 1}
                onOpen={agentHandlers.onOpen}
              />
            ))
          : null}
      </Fragment>
    )
  }

  const renderFolderBlock = (entry: OrderedBotFolderEntry, first: boolean) => {
    const { folder } = entry
    const folded = folds.get(folder.id) ?? folder.folded
    const elsewhereLine =
      folder.elsewhere.length > 0
        ? t('home.bots.listedElsewhere', 'Listed separately: {{names}}', {
            names: folder.elsewhere.join(', ')
          })
        : ''

    return (
      <Fragment key={folder.id}>
        <SectionHeader
          variant="prominent"
          title={folder.title}
          count={folder.keys.length}
          expanded={!folded}
          onToggle={() => setFolded(folder.id, !folded)}
          first={first}
        />
        <Presence>{!folded ? folder.rows.map(renderBotWithWorkers) : null}</Presence>
        <Presence>
          {!folded && elsewhereLine ? <Text style={styles.elsewhere}>{elsewhereLine}</Text> : null}
        </Presence>
      </Fragment>
    )
  }

  const listStyle = [
    { paddingBottom: props.bottomInset + spacing.md },
    isWideLayout && {
      maxWidth: contentMaxWidth,
      width: '100%' as const,
      alignSelf: 'center' as const
    }
  ]

  const localConfiguredButEmpty =
    localFoldersConfig.folders.length > 0 && activeFolders.length === 0 && listedRows.length > 0

  const mainContent = gate ? (
    gate
  ) : (
    <>
      <ScrollAnimated.ScrollView {...tabTitle.scrollProps} contentContainerStyle={listStyle}>
        {listedRows.length === 0 ? (
          <MobileHomeTabEmpty
            icon={FolderKanban}
            title={t('home.folders.emptyTitle', 'No bot folders yet')}
            message={t(
              'home.folders.emptyMessage',
              'Use Manage to organize bots locally or import folder JSON from desktop.'
            )}
          />
        ) : (
          <>
            {localConfiguredButEmpty ? (
              <Text style={styles.localNotice}>
                {t(
                  'home.folders.localUnmatchedNotice',
                  '{{count}} local folders configured, none matching bots on this host.',
                  { count: localFoldersConfig.folders.length }
                )}
              </Text>
            ) : null}
            {arranged.pinned.length > 0 ? (
              <>
                <SectionHeader
                  variant="prominent"
                  title={t('home.bots.pinnedLabel', 'Pinned')}
                  count={arranged.pinned.length}
                  expanded={!pinsFolded}
                  onToggle={() => onFoldPins(!pinsFolded)}
                  first={!localConfiguredButEmpty}
                />
                {!pinsFolded
                  ? arranged.pinned.map((entry) =>
                      entry.kind === 'bot'
                        ? renderBotWithWorkers(entry.row)
                        : renderFolderBlock(entry, false)
                    )
                  : null}
              </>
            ) : null}
            {arranged.folders.map((entry, idx) =>
              renderFolderBlock(
                entry,
                !localConfiguredButEmpty && arranged.pinned.length === 0 && idx === 0
              )
            )}
            {arranged.loose.length > 0 ? (
              <>
                <SectionHeader
                  variant="prominent"
                  title={
                    arranged.folders.length > 0
                      ? t('home.folders.ungrouped', 'Ungrouped')
                      : t('home.bots.allBots', 'All bots')
                  }
                  count={arranged.loose.length}
                  first={
                    !localConfiguredButEmpty &&
                    arranged.pinned.length === 0 &&
                    arranged.folders.length === 0
                  }
                />
                {arranged.loose.map(renderBotWithWorkers)}
              </>
            ) : null}
          </>
        )}
      </ScrollAnimated.ScrollView>
      <PullDownMenu
        visible={menuOpen}
        anchorRef={newRef}
        groups={[newActions]}
        onClose={() => setMenuOpen(false)}
      />
      {newGroup.sheets}
      {overlay}
    </>
  )

  return (
    <>
      {header}
      {mainContent}
      {managerSheet}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  manageBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 30,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.sheetGroup,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    marginRight: spacing.xs
  },
  manageBtnPressed: {
    backgroundColor: colors.translucentFill
  },
  manageBtnLabel: {
    ...type.meta,
    fontSize: 12,
    fontWeight: '600',
    color: colors.textPrimary
  },
  workerBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    flexShrink: 0,
    paddingLeft: 2
  },
  workerBadgePressed: {
    opacity: 0.55
  },
  workerBadgeCount: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  },
  workerChevronOpen: {
    transform: [{ rotate: '180deg' }]
  },
  localNotice: {
    ...type.rowSubtitle,
    color: colors.textSecondary,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs
  },
  elsewhere: {
    ...type.rowSubtitle,
    color: colors.textMuted,
    paddingLeft: spacing.lg,
    paddingRight: spacing.lg,
    paddingBottom: spacing.md
  }
}))
