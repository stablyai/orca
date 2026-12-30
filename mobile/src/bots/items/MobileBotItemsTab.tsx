// The bot panel's Items tab: Orca's asks leading Needs you whatever the item read says, then the bot's
// items grouped as the desktop groups them (Needs you, In progress and
// Closed open; Planned, Snoozed and Stale folded; a group with no rows not shown), five rows then Show N more. Long-press opens a row's actions;
// Select there starts multi-select, where taps check rows and a floating bar moves them all at once.
import { useMemo, useState, type ReactNode } from 'react'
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
} from '../../../../src/shared/bots/bot-item-groups'
import { mergeBotItemsByUid } from '../../../../src/shared/bots/items/bot-item-merge'
import type { BotItem } from '../../../../src/shared/bots/items/bot-items'
import { botItemWalkOf, type BotItemWalk } from '../../../../src/shared/bots/items/bot-item-walk'
import { botItemGroupName } from '../../../../src/shared/bots/items/bot-item-status-name'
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
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { stylesSheet } from './MobileBotItemsTab.styles'
import { useThemedStyles } from '../../theme/themed-styles'
import { MobileBotTextButton } from '../core/MobileBotTextButton'
import type { PhoneBot } from '../core/host-bots-operations'
import { MobileBotItemsAllClear } from './MobileBotItemsAllClear'
import { MobileBotItemRow } from './MobileBotItemRow'
import { MobileBotNeedsYouGroup } from './MobileBotNeedsYouGroup'
import { createWorkerApprovalScope } from './worker-approval-stream-store'
import { HeldWorkerApprovalStreams } from './MobileBotWorkerApprovalAnswers'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  needsYouItemKey,
  openPhoneAsk,
  type PhoneAsk,
  type PhoneAskOpeners
} from './phone-needs-you-asks'
import type { BotItemSheet } from './MobileBotItemSheets'
import type { PhoneBotItems } from './use-phone-bot-items'
import type { ToastContent } from '../../components/feedback/toast-content'
import { useNeedsYouAnswersOwner, useNeedsYouUnanswered } from './needs-you-held-answers'
import { shownRowCount } from '../../../../src/shared/list-overflow'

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
  showing,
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
  /** Items is the chosen tab: hidden, it sends the answers it holds and opens nothing late. */
  showing: boolean
  /** False while covered by a detail page or hidden route: releases row thumbnails. */
  listVisible?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { read } = items
  useNeedsYouAnswersOwner(showing, showToast)
  const botName = bot.name
  const failed = items.error !== null
  const all = useMemo(() => mergeBotItemsByUid(read?.items ?? [], items.items), [read, items.items])
  const shown = useMemo(() => filterBotItems(all, filter), [all, filter])
  const groups = useMemo(
    () => groupBotItems(shown, staleDays, now, seenEventId),
    [shown, staleDays, now, seenEventId]
  )
  const unansweredNeedsYou = useNeedsYouUnanswered(groups.needs_you, needsYouItemKey)
  const visibleGroups = useMemo(
    () =>
      unansweredNeedsYou === groups.needs_you
        ? groups
        : { ...groups, needs_you: [...unansweredNeedsYou] },
    [groups, unansweredNeedsYou]
  )
  const filtered = filter.needsYou
  const below = filtered ? null : after
  const workerApprovals = useMemo(() => createWorkerApprovalScope(client), [client])
  const heldStreams = <HeldWorkerApprovalStreams scope={workerApprovals} disabled={!online} />
  const asksOnly = (
    <MobileBotNeedsYouGroup
      workerApprovals={workerApprovals}
      botName={botName}
      asks={asks}
      items={[]}
      now={now}
      disabled={!online}
      renderItem={() => null}
      onOpenAsk={(ask) => openPhoneAsk(ask, askOpeners)}
      onDeclineAccess={askOpeners.decline}
      client={client}
      hostName={hostName}
      showToast={showToast}
    />
  )
  if (!read) {
    return (
      <>
        {heldStreams}
        {asksOnly}
        {!online ? (
          <MobileOfflineState hostName={hostName} />
        ) : failed ? (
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
  let body: ReactNode
  if (all.length === 0 && !filtered) {
    body = (
      <>
        {asks.length > 0 ? asksOnly : null}
        <MobileBotItemsEmpty
          botName={botName}
          onOpenHome={online && !failed && !bot.paused ? onOpenHome : undefined}
        />
      </>
    )
  } else if (shown.length === 0 && asks.length > 0) {
    body = asksOnly
  } else if (
    shown.length === 0 ||
    (filtered && asks.length === 0 && visibleGroups.needs_you.length === 0)
  ) {
    body = (
      <MobileNoMatchState
        message={t('bots.items.empty.needsYou', 'Nothing needs you.')}
        onClear={onClearFilter}
        clearLabel={t('bots.items.filter.clear', 'Clear filter')}
      />
    )
  } else {
    const disabled = failed || !online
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
            : onOpen(item, botItemWalkOf(visibleGroups, closedTotal, item.uid))
        }
        onLongPress={(anchor) =>
          selecting ? toggle(item) : setSheet({ kind: 'row', item, anchor })
        }
        answers={selecting ? undefined : answers}
        client={client}
        listVisible={listVisible && !failed}
      />
    )
    // Paused and offline say so elsewhere, as on the desktop.
    const allClear =
      !filtered &&
      asks.length === 0 &&
      online &&
      !bot.paused &&
      visibleGroups.needs_you.length + visibleGroups.working.length === 0
    const list = BOT_ITEM_GROUP_IDS.map((id) =>
      id === 'needs_you' ? (
        <MobileBotNeedsYouGroup
          workerApprovals={workerApprovals}
          key={id}
          botName={botName}
          asks={asks}
          items={visibleGroups.needs_you}
          now={now}
          disabled={disabled}
          renderItem={(item, answers) => row(item, id, answers)}
          onOpenAsk={(ask) => openPhoneAsk(ask, askOpeners)}
          onDeclineAccess={askOpeners.decline}
          client={client}
          hostName={hostName}
          showToast={showToast}
        />
      ) : (
        <ItemGroup
          key={id}
          id={id}
          items={groups[id]}
          total={id === 'closed' ? Math.max(closedTotal, groups.closed.length) : groups[id].length}
          online={online}
          onMoreClosed={id === 'closed' && !filter.needsYou ? items.loadMoreClosed : null}
          isUnseen={(item) => isBotItemUnseen(item, seenEventId)}
          renderItem={(item) => row(item, id)}
          onCancelAll={
            id === 'stale' && groups.stale.length > 0 && !failed && online
              ? () => setSheet({ kind: 'stale', items: groups.stale, reason: staleReason })
              : null
          }
        />
      )
    )
    body = (
      <>
        {allClear ? <MobileBotItemsAllClear /> : null}
        {list}
      </>
    )
  }
  return (
    <>
      {heldStreams}
      {/* A kept list while the host is out: its rows are off, and this says why. */}
      <RouteOfflineBanner host={{ name: hostName, client, online }} />
      {online && failed ? <ReadFailed onRetry={items.retry} /> : null}
      <View
        style={
          failed || !online
            ? styles.dimmed
            : all.length === 0 && !filtered && !asks.length
              ? styles.fill
              : undefined
        }
      >
        {body}
      </View>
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
  if (total === 0) {
    return null
  }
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
      {folded ? null : (
        <ListGroup separatorInset={LIST_LEADING_INSET}>
          {[
            ...items.slice(0, listed).map(renderItem),
            ...(more > 0
              ? [
                  <ListRow
                    key="more"
                    title={t('bots.items.group.showMore', 'Show {{count}} more', { count: more })}
                    busy={reading}
                    disabled={!online && listed === items.length}
                    leading={<View />}
                    onPress={() => void showMore()}
                  />
                ]
              : [])
          ]}
        </ListGroup>
      )}
    </View>
  )
}
