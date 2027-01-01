// The bot panel's Items tab: Orca's asks leading Needs you whatever the item read says, then the bot's
// items grouped as the desktop groups them (Needs you, In progress and
// Closed open; Planned, Snoozed and Stale folded; a group with no rows not shown), five rows then Show N more. Long-press opens a row's actions;
// Select there starts multi-select, where taps check rows and a floating bar moves them all at once.
import { useContext, useMemo, useState, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import { MobileBotItemsEmpty } from './MobileBotItemsEmpty'
import {
  BOT_ITEM_GROUP_IDS,
  BOT_ITEM_GROUP_ROWS,
  botItemGroupNextStep,
  BOT_ITEM_GROUPS_FOLDED_BY_DEFAULT,
  filterBotItems,
  groupBotItems,
  isBotItemUnseen,
  type BotItemFilter,
  type BotItemGroupId
} from '#shared/bots/bot-item-groups'
import { mergeBotItemsByUid } from '#shared/bots/items/bot-item-merge'
import type { BotItem } from '#shared/bots/items/bot-items'
import { botItemWalkOf, type BotItemWalk } from '#shared/bots/items/bot-item-walk'
import { botItemGroupName } from '#shared/bots/items/bot-item-status-name'
import {
  MobileLoadErrorState,
  MobileNoMatchState,
  MobileStateView
} from '../../components/feedback/MobileStateView'
import { MobileOfflineState } from '../../components/host-connection/MobileOfflineState'
import { RouteOfflineBanner } from '../../components/host-connection/RouteOfflineBanner'
import {
  ListGroup,
  ListRow,
  SectionHeader,
  LIST_LEADING_INSET
} from '../../components/list/ListGroup'
import { MovingRows, TouchedList, useMovingRows } from '../../components/list/moving-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { stylesSheet } from './MobileBotItemsTab.styles'
import { useThemedStyles } from '../../theme/themed-styles'
import { MobileBotTextButton } from '../core/MobileBotTextButton'
import type { PhoneBot } from '../core/host-bots-operations'
import { BotHostConnectedContext } from '../panel/bot-host-connected'
import { MobileBotItemsAllClear } from './MobileBotItemsAllClear'
import { MobileBotItemRow } from './MobileBotItemRow'
import { MobileBotNeedsYouGroup } from './MobileBotNeedsYouGroup'
import { createWorkerApprovalScope } from './worker-approval-stream-store'
import { HeldWorkerApprovalStreams } from './MobileBotWorkerApprovalAnswers'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  needsYouItemKey,
  openPhoneAsk,
  unansweredNow,
  type PhoneAsk,
  type PhoneAskOpeners
} from './phone-needs-you-asks'
import type { BotItemSheet } from './MobileBotItemSheets'
import type { PhoneBotItems } from './use-phone-bot-items'
import type { ToastContent } from '../../components/feedback/toast-content'
import { useNeedsYouAnswersOwner, useNeedsYouUnanswered } from './needs-you-held-answers'
import { shownRowCount } from '#shared/list-overflow'

export function MobileBotItemsTab({
  bot,
  items,
  filter,
  onClearFilter,
  staleDays,
  seenEventId,
  now,
  online,
  hostName,
  selected,
  onSelected,
  onOpen,
  onOpenHome,
  setSheet,
  after,
  asks,
  askOpeners,
  client,
  showToast,
  panelShown,
  listVisible = true
}: {
  bot: PhoneBot
  items: PhoneBotItems
  filter: BotItemFilter
  onClearFilter: () => void
  staleDays: number | null
  /** The seen mark as the panel opened: rows changed since keep their dot while it stays open. */
  seenEventId: string
  now: number
  online: boolean
  hostName: string
  /** Checked rows; empty when not selecting. */
  selected: ReadonlySet<string>
  onSelected: (next: ReadonlySet<string>) => void
  /** `walk`: the item's section as it shows now, which the item page steps through. */
  onOpen: (item: BotItem, walk: BotItemWalk | null) => void
  setSheet: (sheet: BotItemSheet) => void
  onOpenHome?: () => void
  /** Automations and Up next, below the groups as on the desktop; hidden while filtered. */
  after: ReactNode
  /** Orca's asks the phone reads; they lead Needs you whatever the items say. */
  asks: readonly PhoneAsk[]
  askOpeners: PhoneAskOpeners
  client: RpcClient | null
  showToast: (toast: string | ToastContent) => void
  /** False while another route covers the panel or another tab shows: what is held goes, as its toast
   *  can’t be seen. */
  panelShown: boolean
  /** False while covered by a detail page or hidden route: releases row thumbnails. */
  listVisible?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { read } = items
  useNeedsYouAnswersOwner(panelShown, showToast)
  const connected = useContext(BotHostConnectedContext)
  const botName = bot.name
  const failed = items.error !== null
  const all = useMemo(() => mergeBotItemsByUid(read?.items ?? [], items.items), [read, items.items])
  const shown = useMemo(() => filterBotItems(all, filter), [all, filter])
  const groups = useMemo(
    () => groupBotItems(shown, staleDays, now, seenEventId),
    [shown, staleDays, now, seenEventId]
  )
  // With the answered ones whose line still shows.
  const needsYou = useNeedsYouUnanswered(groups.needs_you, needsYouItemKey, undefined, true)
  const asking = asks.length + needsYou.length > 0
  const filtered = filter.needsYou
  const below = filtered ? null : after
  const workerApprovals = useMemo(() => createWorkerApprovalScope(client), [client])
  const heldStreams = <HeldWorkerApprovalStreams scope={workerApprovals} disabled={!connected} />
  const needsYouGroup = (
    disabled: boolean,
    renderItem: Parameters<typeof MobileBotNeedsYouGroup>[0]['renderItem']
  ) =>
    asking ? (
      <MobileBotNeedsYouGroup
        key="needs_you"
        workerApprovals={workerApprovals}
        botName={botName}
        asks={asks}
        items={needsYou}
        now={now}
        disabled={disabled}
        renderItem={renderItem}
        onOpenAsk={(ask) => openPhoneAsk(ask, askOpeners)}
        onDeclineAccess={askOpeners.decline}
        client={client}
        hostName={hostName}
        showToast={showToast}
      />
    ) : null
  if (!read) {
    return (
      <>
        {heldStreams}
        <TouchedList>
          <MovingRows>{needsYouGroup(!online, () => null)}</MovingRows>
        </TouchedList>
        {!online ? (
          <MobileOfflineState hostName={hostName} />
        ) : failed && connected ? (
          <MobileLoadErrorState
            error={items.error}
            title={t('bots.items.readFailedTitle', 'Couldn’t load items')}
            onRetry={items.retry}
          />
        ) : (
          <MobileStateView loading title={t('bots.items.loading', 'Loading items…')} />
        )}
        {below}
      </>
    )
  }
  const selecting = selected.size > 0
  const closedTotal = filter.needsYou
    ? groups.closed.length
    : (read.counts.done ?? 0) + (read.counts.canceled ?? 0)
  const toggle = (item: BotItem) => {
    const next = new Set(selected)
    if (next.has(item.uid)) {
      next.delete(item.uid)
    } else {
      next.add(item.uid)
    }
    onSelected(next)
  }
  const staleReason =
    staleDays === null
      ? ''
      : t('bots.items.stale.reason', 'No activity for {{count}} days.', { count: staleDays })
  const state =
    all.length === 0 && !filtered ? (
      <MobileBotItemsEmpty
        botName={botName}
        onOpenHome={online && !failed && !bot.paused ? onOpenHome : undefined}
      />
    ) : !asking && (filtered || shown.length === 0) ? (
      <MobileNoMatchState
        message={t('bots.items.empty.needsYou', 'Nothing needs you.')}
        onClear={onClearFilter}
        clearLabel={t('bots.items.filter.clear', 'Clear filter')}
      />
    ) : null
  const disabled = !online || (failed && shown.length > 0)
  const row = (item: BotItem, id: BotItemGroupId, answers?: (open: () => void) => ReactNode) => (
    <MobileBotItemRow
      key={item.uid}
      item={item}
      stale={id === 'stale'}
      snoozed={id === 'snoozed'}
      unseen={isBotItemUnseen(item, seenEventId)}
      checked={selecting ? selected.has(item.uid) : null}
      now={now}
      disabled={disabled}
      onPress={() =>
        selecting
          ? toggle(item)
          : onOpen(item, botItemWalkOf(unansweredNow(groups), closedTotal, item.uid))
      }
      onLongPress={(anchor) => (selecting ? toggle(item) : setSheet({ kind: 'row', item, anchor }))}
      answers={selecting ? undefined : answers}
      client={client}
      listVisible={listVisible && !failed}
    />
  )
  // Paused and offline say so elsewhere, as on the desktop.
  const allClear =
    !state && !filtered && !asking && online && !bot.paused && groups.working.length === 0
  const totalOf = (id: BotItemGroupId) =>
    id === 'closed' ? Math.max(closedTotal, groups.closed.length) : groups[id].length
  const list = BOT_ITEM_GROUP_IDS.map((id) =>
    id === 'needs_you' ? (
      needsYouGroup(disabled, (item, answers) => row(item, id, answers))
    ) : !state && totalOf(id) > 0 ? (
      <ItemGroup
        key={id}
        id={id}
        items={groups[id]}
        total={totalOf(id)}
        online={online}
        onMoreClosed={id === 'closed' && !filter.needsYou ? items.loadMoreClosed : null}
        isUnseen={(item) => isBotItemUnseen(item, seenEventId)}
        renderItem={(item) => row(item, id)}
        onCancelAll={
          id === 'stale' && !failed && online
            ? () => setSheet({ kind: 'stale', items: groups.stale, reason: staleReason })
            : null
        }
      />
    ) : null
  )
  return (
    <>
      {heldStreams}
      {/* A kept list while the host is out: its rows are off, and this says why. */}
      <RouteOfflineBanner host={{ name: hostName, client, online: connected }} />
      {connected && failed ? <ReadFailed onRetry={items.retry} /> : null}
      {/* Rows that are off dim themselves; dimming the list too made them unreadable. */}
      <TouchedList
        style={
          online && !failed && all.length === 0 && !filtered && !asks.length
            ? styles.fill
            : undefined
        }
      >
        <MovingRows scope={String(filtered)}>
          {allClear ? <MobileBotItemsAllClear key="all-clear" /> : null}
          {list}
        </MovingRows>
        {state}
      </TouchedList>
      {below}
    </>
  )
}

/** A re-read that failed, over the last good list it keeps up. */
export function ReadFailed({ onRetry }: { onRetry: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <ListGroup style={styles.failed}>
      <ListRow
        title={t('bots.items.readFailedShort', 'Couldn’t load items.')}
        subtitle={t('bots.items.lastRead', 'Showing the last items read.')}
        accessory={<MobileBotTextButton label={t('bots.items.retry', 'Retry')} onPress={onRetry} />}
      />
    </ListGroup>
  )
}

/** One folding group under its "Name N" header, five rows then Show N more; Closed reads more pages. */
export function ItemGroup({
  id,
  items,
  total,
  online,
  onMoreClosed,
  isUnseen,
  renderItem,
  onCancelAll
}: {
  id: BotItemGroupId
  items: BotItem[]
  total: number
  online: boolean
  onMoreClosed: (() => Promise<unknown>) | null
  /** Changed since its bot's Items were last opened. */
  isUnseen: (item: BotItem) => boolean
  renderItem: (item: BotItem) => ReactNode
  onCancelAll: (() => void) | null
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [folded, setFolded] = useState(BOT_ITEM_GROUPS_FOLDED_BY_DEFAULT.has(id))
  const [shown, setShown] = useState(BOT_ITEM_GROUP_ROWS)
  const [reading, setReading] = useState(false)
  const fresh = id === 'closed' ? items.filter(isUnseen) : []
  const listed = Math.min(items.length, shownRowCount(total, shown))
  const more = total - listed
  const showMore = async () => {
    const next = botItemGroupNextStep({
      shown,
      step: BOT_ITEM_GROUP_ROWS,
      loaded: items.length,
      total
    })
    if (next.read && online && onMoreClosed) {
      setReading(true)
      await onMoreClosed().catch(() => {})
      setReading(false)
    }
    setShown(next.shown)
  }
  const rows = useMovingRows([
    ...items.slice(0, listed).map(renderItem),
    more > 0 ? (
      <ListRow
        key="more"
        title={t('bots.items.group.showMore', 'Show {{count}} more', { count: more })}
        busy={reading}
        disabled={!online && listed === items.length}
        leading={<View />}
        onPress={() => void showMore()}
      />
    ) : null
  ])
  return (
    <View>
      <SectionHeader
        title={botItemGroupName(id, t)}
        count={total}
        accessibilityLabel={`${botItemGroupName(id, t)} ${total}`}
        variant="prominent"
        expanded={!folded}
        onToggle={() => setFolded(!folded)}
        action={
          onCancelAll && !folded ? (
            <MobileBotTextButton
              label={t('bots.items.stale.cancelAll', 'Cancel all')}
              onPress={onCancelAll}
            />
          ) : undefined
        }
        trailing={
          fresh.length > 0 && folded ? (
            <View style={styles.fresh}>
              <View style={styles.unseen} />
              <Text style={styles.freshText}>
                {t('bots.items.group.new', '{{count}} new', { count: fresh.length })}
              </Text>
            </View>
          ) : undefined
        }
      />
      <MovingRows taps>
        {folded ? null : (
          <ListGroup key="rows" separatorInset={LIST_LEADING_INSET}>
            {rows}
          </ListGroup>
        )}
      </MovingRows>
    </View>
  )
}
