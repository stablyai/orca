import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { itemChatTarget } from './items/item-chat-target'
import { ScrollView, View } from 'react-native'
import { Inbox, ListFilter } from 'lucide-react-native'
import {
  BOT_ITEM_GROUP_IDS,
  botItemStaleDays,
  type BotItemGroupId
} from '../../../src/shared/bots/bot-item-groups'
import { needsYouFollowStatus } from '../../../src/shared/bots/items/bot-item-walk'
import type { BotItem } from '../../../src/shared/bots/items/bot-items'
import { botItemWalkOf } from '../../../src/shared/bots/items/bot-item-walk'
import { BottomDrawer, OptionPager, useOptionPager } from '../components/bottom-drawer/BottomDrawer'
import { TransientToast, useTransientToast } from '../components/feedback/TransientToast'
import { GroupItemsDictationHost, type GroupItemsDictation } from './bot-group-items-dictation-host'
import {
  MobileLoadErrorState,
  MobileNoMatchState,
  MobileOfflineState,
  MobileStateView
} from '../components/feedback/MobileStateView'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useNow } from '../hooks/use-now'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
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
import { needsYouItemKey, openPhoneAsk, type PhoneAsk } from './items/phone-needs-you-asks'
import { useBotItemMoves } from './items/use-bot-item-moves'
import { usePhoneBotItemWalk } from './items/use-phone-bot-item-walk'
import { MobileBotGroupItemsFilter, MobileBotGroupScopeChip } from './MobileBotGroupItemsFilter'
import { useMobileBotGroupItemOpeners } from './use-mobile-bot-group-item-openers'
import { memberItemReads, useMobileBotGroupItems } from './use-mobile-bot-group-items'
import { mobileGroupOwnerBadge, useMobileGroupSources } from './phone-group-item-source'
import type { BotGroupItemReads } from './use-mobile-bot-group-transcript'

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
  hostName: string
  /** Opens one of the group's rooms: the original's (undefined) or a thread's. */
  onOpenRoom: (threadId: string | undefined) => void
  dictation?: GroupItemsDictation
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const pager = useOptionPager<Page>()
  // Each open lands on the list, as the bot panel's does.
  const { forget } = pager
  useEffect(() => void (visible && forget()), [visible, forget])
  // A worker lookup that answers after the drawer closed, or its item was left, opens nothing.
  const showing = useRef<{ visible: boolean; item: string | null }>({ visible, item: null })
  const { message, action, showToast } = useTransientToast()
  useNeedsYouAnswersOwner(visible, showToast)
  const workerApprovals = useMemo(() => createWorkerApprovalScope(client), [client])
  const [sheet, setSheet] = useState<BotItemSheet | null>(null)
  const [boxHeight, setBoxHeight] = useState(0)
  const now = useNow(60_000, visible)
  const moves = useBotItemMoves({ client, hostName, showToast })
  // Through the rows as shown: a member's Closed pages aren't read past what the list has.
  const listedRef = useRef<readonly BotItem[]>([])
  const needsYouRef = useRef<readonly string[]>([])
  const walk = usePhoneBotItemWalk({
    items: { loadMoreClosed: null, closedEnded: true },
    pager,
    showToast,
    opened: visible,
    needsYouUids: () => needsYouRef.current
  })

  const read = useMobileBotGroupItems({
    visible,
    online,
    client,
    hostKey: hostBotsKey(hostId, executionHost),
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
  const unansweredNeedsYou = useNeedsYouUnanswered(groups.needs_you, needsYouItemKey)
  const visibleGroups = useMemo(
    () =>
      unansweredNeedsYou === groups.needs_you
        ? groups
        : { ...groups, needs_you: [...unansweredNeedsYou] },
    [groups, unansweredNeedsYou]
  )
  const needsYouShown = visibleGroups.needs_you.length + asks.length
  listedRef.current = BOT_ITEM_GROUP_IDS.flatMap((id) => visibleGroups[id])
  needsYouRef.current = visibleGroups.needs_you.map((item) => item.uid)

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
        worker: (worker) =>
          open.worker(worker, () => showing.current.visible && showing.current.item === null),
        // The group lists no access requests.
        access: () => {}
      })
    },
    [askBots, open]
  )

  let body: ReactNode
  if (!online) {
    body = <MobileOfflineState hostName={hostName} />
  } else if (!allRead) {
    body = failed ? (
      <MobileLoadErrorState
        error={read.error}
        title={t('bots.items.readFailedTitle', 'Couldn’t load items')}
        onRetry={retry}
      />
    ) : (
      <MobileStateView loading title={t('bots.items.loading', 'Loading items…')} />
    )
  } else if (
    asks.length === 0 &&
    BOT_ITEM_GROUP_IDS.every((id) => visibleGroups[id].length === 0) &&
    closedTotal === 0
  ) {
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
          disabled={failed}
          owner={mobileGroupOwnerBadge(owner, itemSourceOf(item))}
          onPress={() =>
            walk.open(item, botItemWalkOf(visibleGroups, visibleGroups.closed.length, item.uid))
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
      fresh &&
      botIds === null &&
      !needsYouOnly &&
      asks.length === 0 &&
      (group?.remoteMembers?.length ?? 0) === 0 &&
      BOT_ITEM_GROUP_IDS.some((id) => visibleGroups[id].length > 0) &&
      visibleGroups.needs_you.length + working === 0
    const clearGroup = scope === 'group' ? group?.name : undefined
    body = (
      <>
        {allClear ? <MobileBotGroupItemsAllClear members={members} groupName={clearGroup} /> : null}
        {BOT_ITEM_GROUP_IDS.map((id) =>
          id === 'needs_you' ? (
            <MobileBotNeedsYouGroup
              workerApprovals={workerApprovals}
              key={id}
              botName={group?.name ?? ''}
              asks={asks.map(({ ask }) => ask)}
              ownerOf={ownerOfAsk}
              items={visibleGroups.needs_you}
              now={now}
              disabled={failed}
              renderItem={(item, answers) => row(item, id, answers)}
              onOpenAsk={openAsk}
              client={client}
              hostName={hostName}
              showToast={showToast}
            />
          ) : (
            <ItemGroup
              key={id}
              id={id}
              items={groups[id]}
              total={
                id === 'closed' ? Math.max(closedTotal, groups.closed.length) : groups[id].length
              }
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
          )
        )}
      </>
    )
  }

  const summary = [
    needsYouShown > 0
      ? t('bots.groups.items.needsYouCount', '{{count}} needs you', { count: needsYouShown })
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
      <ScrollView
        style={styles.root}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {allRead && failed && online ? <ReadFailed onRetry={retry} /> : null}
        {body}
      </ScrollView>
    </View>
  )

  const page = pager.page
  const shownItem = page?.startsWith('item:') ? walk.shown(page.slice('item:'.length)) : null
  const itemUid = shownItem?.uid ?? null
  const itemBot = itemUid ? ownerOf.get(itemUid) : undefined
  useEffect(() => {
    showing.current = { visible, item: itemUid }
  }, [visible, itemUid])
  const pageNode =
    page === 'filter' ? (
      <MobileBotGroupItemsFilter read={read} onDone={pager.close} />
    ) : shownItem && itemBot ? (
      <MobileBotItemPage
        key={shownItem.uid}
        {...shownItem}
        client={client}
        hostKey={hostBotsKey(hostId, executionHost)}
        hostId={hostId}
        executionHost={executionHost}
        bot={itemBot}
        showToast={showToast}
        reads={memberItemReads(read.reads, itemBot.id)}
        online={online}
        hostName={hostName}
        onBack={pager.close}
        setSheet={setSheet}
        onOpenChat={openChat}
        onOpenWorker={(worker) =>
          open.worker(worker, () => showing.current.visible && showing.current.item === itemUid)
        }
        onOpenFile={(path, options) =>
          open.file(
            itemBot,
            path,
            () => showing.current.visible && showing.current.item === itemUid,
            options
          )
        }
        onCommentBoxHeight={setBoxHeight}
        onAnswerAccepted={(uid, commentId) => {
          const byUid = new Map(listedRef.current.map((item) => [item.uid, item]))
          walk.advanceAfterAcceptedAnswer(uid, commentId, (id) => {
            const item = byUid.get(id)
            const owner = item ? ownerOf.get(item.uid) : undefined
            return needsYouFollowStatus(item, botItemStaleDays(owner?.itemsStale), Date.now())
          })
        }}
      />
    ) : null

  return (
    <>
      {/* Outside the drawer and its modal host, which remount their children: the last reads stay. */}
      {read.readers}
      {visible ? (
        <HeldWorkerApprovalStreams scope={workerApprovals} disabled={!online || failed} />
      ) : null}
      <GroupItemsDictationHost dictation={dictation}>
        <BottomDrawer
          visible={visible}
          onClose={onClose}
          fillAvailable
          contentScrollable={false}
          dragContentToDismiss={false}
        >
          <View style={styles.root}>
            <OptionPager pager={pager} main={main} page={pageNode} fill />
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
          online={online}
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
