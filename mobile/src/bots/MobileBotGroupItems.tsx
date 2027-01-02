import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { itemChatTarget } from './items/item-chat-target'
import { ScrollView, type ScrollViewInstance, View } from 'react-native'
import { Inbox, ListFilter } from 'lucide-react-native'
import { BOT_ITEM_GROUP_IDS, type BotItemGroupId } from '#shared/bots/bot-item-groups'
import type { BotItem } from '#shared/bots/items/bot-items'
import { botItemWalkOf } from '#shared/bots/items/bot-item-walk'
import { BottomDrawer, OptionPager, useOptionPager } from '../components/bottom-drawer/BottomDrawer'
import { useBottomDrawerModalHostBackClaim } from '../components/bottom-drawer/bottom-drawer-modal-host-scope'
import { TransientToast, useTransientToast } from '../components/feedback/TransientToast'
import { GroupItemsDictationHost, type GroupItemsDictation } from './bot-group-items-dictation-host'
import {
  MobileLoadErrorState,
  MobileNoMatchState,
  MobileStateView
} from '../components/feedback/MobileStateView'
import { MobileOfflineState } from '../components/host-connection/MobileOfflineState'
import { MovingRows, TouchedList } from '../components/list/moving-rows'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { SheetTopFade } from '../components/bottom-drawer/sheet-top-fade'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useNow } from '../hooks/use-now'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { MobileNativeChatStateProvider } from '../session/native-chat/status/MobileNativeChatStateProvider'
import { MobileNativeChatComposerNotices } from '../session/native-chat/status/MobileNativeChatComposerNotices'
import type { MobileNativeChatHostOutage } from '../session/native-chat/status/mobile-native-chat-host-outage'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useCalmOnline } from '../transport/connection/calm-connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { hostBotsKey } from './core/host-bots-read'
import type { PhoneBot } from './core/host-bots-operations'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import { MobileBotFaceStack } from './avatars/MobileBotFaceStack'
import { MobileBotItemPage } from './items/MobileBotItemPage'
import { MobileBotGroupItemsAllClear } from './items/MobileBotItemsAllClear'
import { MobileBotItemRow } from './items/MobileBotItemRow'
import { MobileBotItemSheets, type BotItemSheet } from './items/MobileBotItemSheets'
import { ItemGroup, ReadFailed } from './items/MobileBotItemsTab'
import { MobileBotNeedsYouGroup } from './items/MobileBotNeedsYouGroup'
import { createWorkerApprovalScope } from './items/worker-approval-stream-store'
import { HeldWorkerApprovalStreams } from './items/MobileBotWorkerApprovalAnswers'
import { useNeedsYouAnswersOwner, useNeedsYouUnanswered } from './items/needs-you-held-answers'
import {
  needsYouItemKey,
  openPhoneAsk,
  unansweredNow,
  type PhoneAsk
} from './items/phone-needs-you-asks'
import { useBotItemMoves } from './items/use-bot-item-moves'
import { usePhoneBotItemWalk } from './items/use-phone-bot-item-walk'
import { useBotItemVisit } from './items/use-bot-item-visit'
import { MobileBotGroupItemsFilter, MobileBotGroupScopeChip } from './MobileBotGroupItemsFilter'
import { useMobileBotGroupItemOpeners } from './use-mobile-bot-group-item-openers'
import {
  memberItemReads,
  useMobileBotGroupItems,
  type MobileBotGroupItemsRead
} from './use-mobile-bot-group-items'
import { mobileGroupOwnerBadge, useMobileGroupSources } from './phone-group-item-source'
import type { BotGroupItemReads } from './use-mobile-bot-group-transcript'

function groupItemsState(
  read: MobileBotGroupItemsRead,
  needsYou: number,
  online: boolean,
  waitingForHost: boolean
) {
  if (
    (read.allRead || !online) &&
    (read.asks.length > 0 ||
      read.closedTotal > 0 ||
      BOT_ITEM_GROUP_IDS.some((id) => (id === 'needs_you' ? needsYou : read.groups[id].length) > 0))
  ) {
    return 'rows'
  }
  if (!online) {
    return waitingForHost ? 'loading' : 'offline'
  }
  if (read.allRead) {
    return 'empty'
  }
  return read.failed ? 'failed' : 'loading'
}

type Page = 'filter' | `item:${string}`

export function MobileBotGroupItems({
  visible,
  onClose,
  client,
  groupId,
  hostId,
  executionHost,
  bots,
  reads,
  memberIds,
  online,
  waitingForHost,
  outage,
  hostName,
  onOpenRoom,
  dictation
}: {
  visible: boolean
  onClose: () => void
  client: RpcClient | null
  groupId: string
  hostId: string
  executionHost?: ExecutionHostId
  /** The computer's bots, as the room read them. */
  bots: readonly PhoneBot[]
  reads: BotGroupItemReads
  memberIds: RefObject<readonly string[]>
  online: boolean
  waitingForHost: boolean
  outage: MobileNativeChatHostOutage | null
  hostName: string
  /** Opens one of the group's rooms: the original's (undefined) or a thread's. */
  onOpenRoom: (threadId: string | undefined) => void
  dictation?: GroupItemsDictation
}) {
  const styles = useThemedStyles(stylesSheet)
  const list = useRef<ScrollViewInstance>(null)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const pager = useOptionPager<Page>()
  // Each open lands on the list, as the bot panel's does.
  const { forget } = pager
  useEffect(() => void (visible && forget()), [visible, forget])
  const backToList =
    visible && pager.page
      ? () => {
          pager.close()
          return true
        }
      : null
  useBottomDrawerModalHostBackClaim(backToList)
  useBackClaim(backToList)
  const { message, action, showToast } = useTransientToast()
  useNeedsYouAnswersOwner(visible, showToast)
  const workerApprovals = useMemo(() => createWorkerApprovalScope(client), [client])
  const [sheet, setSheet] = useState<BotItemSheet | null>(null)
  const [boxHeight, setBoxHeight] = useState(0)
  const now = useNow(60_000, visible)
  const hostKey = hostBotsKey(hostId, executionHost)
  const moves = useBotItemMoves({ client, hostKey, hostName, showToast })
  // Through the rows as shown: a member's Closed pages aren't read past what the list has.
  const walk = usePhoneBotItemWalk({
    items: { loadMoreClosed: null, closedEnded: true },
    pager,
    showToast,
    opened: visible
  })

  // Wait for a connection to start. Once open, let the room's refreshes handle reconnects.
  const [reading, setReading] = useState(false)
  useEffect(() => {
    setReading((started) => visible && (started || online))
  }, [visible, online])
  const read = useMobileBotGroupItems({
    visible: visible && reading,
    online,
    client,
    hostKey,
    executionHost,
    groupId,
    bots,
    reads,
    memberIds,
    now
  })
  const { group, members, scope, botIds, needsYouOnly, groups, ownerOf, asks, askBots, isUnseen } =
    read
  const { allRead, failed, fresh, filterOn, clearFilter, closedTotal, moreClosed, retry } = read
  const working = groups.working.length
  // Only while the drawer shows: a closed one stays mounted under the room.
  const faces = useMemo(
    () =>
      visible ? members.map((bot) => ({ id: bot.id, avatar: mobileBotAvatarSource(bot) })) : [],
    [visible, members]
  )
  // With the answered ones whose line still shows.
  const needsYou = useNeedsYouUnanswered(groups.needs_you, needsYouItemKey, undefined, true)
  const waitingItems = useNeedsYouUnanswered(groups.needs_you, needsYouItemKey)
  const needsYouShown = waitingItems.length + read.waitingAsks.length

  const page = pager.page
  const shownItem = page?.startsWith('item:') ? walk.shown(page.slice('item:'.length)) : null
  const itemUid = shownItem?.uid ?? null
  const itemBot = itemUid ? ownerOf.get(itemUid) : undefined
  const visit = useBotItemVisit(visible, `${groupId}\n${page ?? ''}\n${itemUid ?? ''}`, client)
  const open = useMobileBotGroupItemOpeners({
    client,
    hostId,
    executionHost,
    group,
    onClose,
    onOpenRoom,
    showToast
  })
  const openChat = (item: BotItem, chatId?: string) => {
    const target = itemChatTarget(item, chatId)
    open.chat(ownerOf.get(item.uid), target.chatId, target.home)
  }
  const { itemSourceOf, askSourceOf } = useMobileGroupSources(read, t)

  const ownerOfAsk = (ask: PhoneAsk) => {
    const bot = askBots.get(ask.key)
    return mobileGroupOwnerBadge(bot, bot ? askSourceOf(ask, bot) : undefined)
  }
  const openAsk = useCallback(
    (ask: PhoneAsk) => {
      const bot = askBots.get(ask.key)
      openPhoneAsk(ask, {
        chat: (chat) => open.chat(bot, chat.chatId, chat.origin === 'home'),
        // Opening an item or closing the drawer meanwhile drops a late lookup.
        worker: (worker) => open.worker(worker, visit()),
        // The group lists no access requests.
        access: () => {}
      })
    },
    [askBots, open, visit]
  )

  const state = groupItemsState(read, needsYou.length, online, waitingForHost)
  const steady = useCalmOnline(online, client)
  const disabled = !steady || failed
  let body: ReactNode
  if (state === 'offline') {
    body = <MobileOfflineState hostName={hostName} />
  } else if (state === 'failed') {
    body = (
      <MobileLoadErrorState
        error={read.error}
        title={t('bots.items.readFailedTitle', 'Couldn’t load items')}
        onRetry={retry}
      />
    )
  } else if (state === 'loading') {
    body = <MobileStateView loading title={t('bots.items.loading', 'Loading items…')} />
  } else if (state === 'empty') {
    const emptyMsg = !needsYouOnly
      ? t('bots.items.empty.filtered', 'No items match.')
      : scope === 'group' && group?.name
        ? t('bots.groups.items.allClearInGroup', 'Nothing needs you in {{group}}', {
            group: group.name
          })
        : t('bots.items.empty.needsYou', 'Nothing needs you.')
    const showAllAction =
      members.length > 0
        ? {
            label: t('bots.groups.items.showEverywhere', 'Show everywhere'),
            onPress: () => read.setScope('all')
          }
        : null
    body = !fresh ? null : filterOn ? (
      <MobileNoMatchState
        message={emptyMsg}
        onClear={clearFilter}
        clearLabel={t('bots.items.filter.clearAll', 'Clear filters')}
      />
    ) : (
      <MobileStateView
        icon={Inbox}
        title={t('bots.groups.items.emptyTitle', 'No items from this group yet')}
        action={showAllAction}
      />
    )
  } else {
    const row = (item: BotItem, id: BotItemGroupId, answers?: (open: () => void) => ReactNode) => {
      const owner = ownerOf.get(item.uid)
      return (
        <MobileBotItemRow
          key={item.uid}
          item={item}
          stale={id === 'stale'}
          snoozed={id === 'snoozed'}
          unseen={isUnseen(item)}
          checked={null}
          now={now}
          disabled={disabled}
          owner={mobileGroupOwnerBadge(owner, itemSourceOf(item))}
          onPress={() =>
            walk.open(item, botItemWalkOf(unansweredNow(groups), groups.closed.length, item.uid))
          }
          onLongPress={(anchor) => setSheet({ kind: 'row', item, anchor })}
          answers={answers}
          client={client}
          listVisible={visible && pager.page === null}
        />
      )
    }
    // Offline is shown elsewhere; remote members aren't read on the phone yet so don't claim all-clear.
    const allClear =
      online &&
      fresh &&
      botIds === null &&
      !needsYouOnly &&
      asks.length === 0 &&
      (group?.remoteMembers?.length ?? 0) === 0 &&
      BOT_ITEM_GROUP_IDS.some((id) => groups[id].length > 0) &&
      needsYou.length + working === 0
    const clearGroup = scope === 'group' ? group?.name : undefined
    const totalOf = (id: BotItemGroupId) =>
      id === 'closed' ? Math.max(closedTotal, groups.closed.length) : groups[id].length
    body = (
      <TouchedList>
        <MovingRows scope={`${scope}:${needsYouOnly}:${botIds?.join() ?? ''}`}>
          {allClear ? (
            <MobileBotGroupItemsAllClear key="all-clear" members={members} groupName={clearGroup} />
          ) : null}
          {BOT_ITEM_GROUP_IDS.map((id) =>
            id === 'needs_you' ? (
              asks.length + needsYou.length > 0 ? (
                <MobileBotNeedsYouGroup
                  workerApprovals={workerApprovals}
                  key={id}
                  botName={group?.name ?? ''}
                  asks={asks.map(({ ask }) => ask)}
                  ownerOf={ownerOfAsk}
                  items={needsYou}
                  now={now}
                  disabled={disabled}
                  renderItem={(item, answers) => row(item, id, answers)}
                  onOpenAsk={openAsk}
                  client={client}
                  hostName={hostName}
                  showToast={showToast}
                />
              ) : null
            ) : totalOf(id) > 0 ? (
              <ItemGroup
                key={id}
                id={id}
                items={groups[id]}
                total={totalOf(id)}
                online={online}
                onMoreClosed={
                  id === 'closed' && !needsYouOnly && moreClosed.length > 0
                    ? async () => {
                        await Promise.all(moreClosed.map((more) => more()))
                      }
                    : null
                }
                isUnseen={isUnseen}
                renderItem={(item) => row(item, id)}
                onCancelAll={null}
              />
            ) : null
          )}
        </MovingRows>
      </TouchedList>
    )
  }

  const summary = [
    needsYouShown > 0
      ? t('bots.groups.items.needsYouCount', '{{count}} need you', {
          count: needsYouShown,
          defaultValue_one: '{{count}} needs you'
        })
      : null,
    working > 0
      ? t('bots.groups.items.workingCount', '{{count}} working', { count: working })
      : null
  ]
    .filter(Boolean)
    .join(' · ')

  const main = (
    <View style={styles.root}>
      <SheetHeader
        title={group?.name ?? t('bots.groups.group', 'Group')}
        titleLeading={
          faces.length > 0 ? (
            <MobileBotFaceStack faces={faces} slot={24} ringColor={colors.sheetSurface} />
          ) : undefined
        }
        {...(summary ? { subtitle: summary } : {})}
        trailingButtons={
          <NavBarButton
            icon={ListFilter}
            accessibilityLabel={t('bots.items.filter.label', 'Filter items')}
            active={filterOn}
            onPress={() => pager.open('filter')}
          />
        }
      />
      {scope === 'all' ? <MobileBotGroupScopeChip onRemove={() => read.setScope('group')} /> : null}
      {state === 'rows' ? (
        <MobileNativeChatStateProvider lockReason="disconnected" hostOutage={outage}>
          <MobileNativeChatComposerNotices />
        </MobileNativeChatStateProvider>
      ) : null}
      <SheetTopFade list={list} />
      <ScrollView
        ref={list}
        style={styles.root}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {allRead && failed && online ? <ReadFailed onRetry={retry} /> : null}
        {body}
      </ScrollView>
    </View>
  )

  const pageNode =
    page === 'filter' ? (
      <MobileBotGroupItemsFilter read={read} onDone={pager.close} />
    ) : shownItem && itemBot ? (
      <MobileBotItemPage
        key={shownItem.uid}
        {...shownItem}
        client={client}
        hostKey={hostKey}
        hostId={hostId}
        executionHost={executionHost}
        bot={itemBot}
        showToast={showToast}
        reads={memberItemReads(read.reads, itemBot.id)}
        online={steady}
        hostName={hostName}
        onBack={pager.close}
        setSheet={setSheet}
        onOpenChat={openChat}
        onOpenWorker={(worker) => open.worker(worker, visit())}
        onOpenFile={(path, options) => open.file(itemBot, path, visit(), options)}
        onCommentBoxHeight={setBoxHeight}
        rowOf={(uid) =>
          BOT_ITEM_GROUP_IDS.flatMap((id) => groups[id]).find((item) => item.uid === uid) ?? null
        }
        isNew={isUnseen}
        onRead={read.noteRead}
      />
    ) : null

  return (
    <>
      {/* Outside the drawer and its modal host, which remount their children: the last reads stay. */}
      {read.readers}
      {visible ? <HeldWorkerApprovalStreams scope={workerApprovals} disabled={disabled} /> : null}
      <GroupItemsDictationHost dictation={dictation}>
        <BottomDrawer
          visible={visible}
          onClose={onClose}
          fillAvailable
          contentScrollable={false}
          dragContentToDismiss={false}
        >
          <View style={styles.root}>
            <OptionPager pager={pager} main={main} page={pageNode} fill inset />
            <TransientToast
              message={message ?? dictation?.toast ?? null}
              action={message ? action : (dictation?.toastAction ?? null)}
              bottomInset={itemUid ? boxHeight : -spacing.lg}
            />
          </View>
        </BottomDrawer>
        <MobileBotItemSheets
          sheet={sheet}
          setSheet={setSheet}
          online={steady}
          hostName={hostName}
          onSelect={null}
          onOpenChat={openChat}
          move={(moved, to, reason) => moves.move(moved, to, reason)}
          snooze={(snoozed, until) => moves.snooze(snoozed, until)}
        />
      </GroupItemsDictationHost>
    </>
  )
}
const stylesSheet = themedStyleSheet(() => ({
  root: { flex: 1 },
  scrollContent: { paddingBottom: spacing.lg }
}))
