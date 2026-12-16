// The bot panel's Items tab: Orca's asks leading Needs you whatever the item read says, then the bot's
// items grouped as the desktop groups them (Needs you, In progress and
// Closed open; Planned, Snoozed and Stale folded; a group with no rows not shown), five rows then Show N more. Long-press opens a row's actions;
// Select there starts multi-select, where taps check rows and a floating bar moves them all at once.
import { useMemo, useState, type ReactNode } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import { CircleCheck, Inbox } from 'lucide-react-native'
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
import { mergeBotItemsByUid } from '../../../../src/shared/bots/bot-item-merge'
import type { BotItem } from '../../../../src/shared/bots/bot-items'
import { botItemWalkOf, type BotItemWalk } from '../../../../src/shared/bots/bot-item-walk'
import { botItemGroupName } from '../../../../src/shared/bots/bot-item-status-name'
import {
  MobileLoadErrorState,
  MobileOfflineState,
  MobileStateView
} from '../../components/feedback/MobileStateView'
import {
  ListGroup,
  ListRow,
  SectionHeader,
  LIST_LEADING_INSET
} from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileBotTextButton } from '../MobileBotTextButton'
import { MobileBotSettingsOffline } from '../MobileBotSettingsOffline'
import type { PhoneBot } from '../host-bots-operations'
import { MobileBotItemsAllClear } from './MobileBotItemsAllClear'
import { MobileBotItemRow } from './MobileBotItemRow'
import { MobileBotNeedsYouGroup } from './MobileBotNeedsYouGroup'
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
  onOpenHome?: () => void
  setSheet: (sheet: BotItemSheet) => void
  /** Automations and Up next, below the groups as on the desktop; hidden while filtered. */
  after: ReactNode
  /** Orca's asks the phone reads; they lead Needs you whatever the items say. */
  asks: readonly PhoneAsk[]
  askOpeners: PhoneAskOpeners
  client: RpcClient | null
  showToast: (toast: string | ToastContent) => void
  /** False while covered by a detail page or hidden route: releases row thumbnails. */
  listVisible?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { read } = items
  useNeedsYouAnswersOwner(true, showToast)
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
  const heldStreams = <HeldWorkerApprovalStreams client={client} disabled={!online} />
  const needsYou = (
    entries: readonly BotItem[] = [],
    renderItem: Parameters<typeof MobileBotNeedsYouGroup>[0]['renderItem'] = () => null
  ) => (
    <MobileBotNeedsYouGroup
      key="needs_you"
      botName={botName}
      asks={asks}
      items={entries}
      now={now}
      disabled={!online || (entries.length > 0 && failed)}
      renderItem={renderItem}
      onOpenAsk={(ask) => openPhoneAsk(ask, askOpeners)}
      onDeclineAccess={askOpeners.decline}
      client={client}
      hostName={hostName}
      showToast={showToast}
    />
  )
  if (!read || ((failed || !online) && !shown.length && !asks.length)) {
    return (
      <>
        {heldStreams}
        {needsYou()}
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
  if (shown.length === 0 && asks.length > 0) {
    body = needsYou()
  } else if (all.length === 0 && !filtered) {
    body = (
      <MobileStateView
        icon={Inbox}
        title={t('bots.items.empty.title', 'No items yet')}
        message={t('bots.items.empty.work', '{{bot}}’s tasks and questions will appear here.', {
          bot: botName
        })}
        action={
          onOpenHome && !bot.paused
            ? { label: t('bots.items.empty.openHome', 'Open Home Chat'), onPress: onOpenHome }
            : null
        }
      />
    )
  } else if (filtered && asks.length === 0 && visibleGroups.needs_you.length === 0) {
    body = (
      <MobileStateView
        icon={CircleCheck}
        title={t('bots.items.empty.allClear', 'Nothing needs you')}
        action={{ label: t('bots.items.filter.clear', 'Clear filter'), onPress: onClearFilter }}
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
      !failed &&
      !bot.paused &&
      visibleGroups.needs_you.length + visibleGroups.working.length === 0
    const list = BOT_ITEM_GROUP_IDS.map((id) =>
      id === 'needs_you' ? (
        needsYou(visibleGroups.needs_you, (item, answers) => row(item, id, answers))
      ) : (
        <ItemGroup
          key={id}
          id={id}
          items={groups[id]}
          total={id === 'closed' ? Math.max(closedTotal, groups.closed.length) : groups[id].length}
          onMoreClosed={id === 'closed' && !filtered && !disabled ? items.loadMoreClosed : null}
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
      {!online ? (
        <MobileBotSettingsOffline hostName={hostName} client={client} online={online} />
      ) : failed ? (
        <ReadFailed onRetry={items.retry} />
      ) : null}
      <View style={!below && styles.fill}>{body}</View>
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
        title={t('bots.items.refreshFailed', 'Couldn’t refresh items')}
        wrapTitle
        subtitle={t('bots.items.lastAvailable', 'Showing the last available items.')}
        subtitleLines={0}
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
  onMoreClosed,
  isUnseen,
  renderItem,
  onCancelAll
}: {
  id: BotItemGroupId
  items: BotItem[]
  total: number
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
  const [read, setRead] = useState<'idle' | 'loading' | 'failed'>('idle')
  if (total === 0) {
    return null
  }
  const fresh = id === 'closed' ? items.filter(isUnseen) : []
  const listed = Math.min(items.length, shownRowCount(total, shown))
  const more = total - listed
  const retry = read === 'failed' && onMoreClosed !== null
  const showMore = async () => {
    const next = botItemGroupNextStep({
      shown,
      step: BOT_ITEM_GROUP_ROWS,
      loaded: items.length,
      total
    })
    // Another bot's successful page can cover the next step while this read still needs a retry.
    if ((next.read || retry) && onMoreClosed) {
      setRead('loading')
      try {
        await onMoreClosed()
      } catch {
        setRead('failed')
        return
      }
    }
    setRead('idle')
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
          {items.slice(0, listed).map(renderItem)}
          {more > 0 ? (
            <ListRow
              key="more"
              title={
                retry
                  ? t('bots.items.group.loadFailed', 'Couldn’t load more items')
                  : t('bots.items.group.showMore', 'Show {{count}} more', { count: more })
              }
              wrapTitle
              busy={read === 'loading'}
              disabled={listed >= items.length && !onMoreClosed}
              leading={read === 'loading' ? <ActivityIndicator size="small" /> : <View />}
              value={retry ? t('common.retry', 'Retry') : undefined}
              onPress={() => void showMore()}
            />
          ) : null}
        </ListGroup>
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  fill: { flexGrow: 1 },
  unseen: {
    width: 6,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.textPrimary
  },
  fresh: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  freshText: { fontSize: typography.metaSize, color: colors.textPrimary },
  failed: { marginTop: spacing.lg }
}))
