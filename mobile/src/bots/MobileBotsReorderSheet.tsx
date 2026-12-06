// Reorder the computer's bots and groups, one order shared with its sidebar, when it sorts them Manual.
// The phone's host list is virtualized, so the drag happens here, on the drag list Terminal shortcuts use.
// Pinned rows and the rest are two lists: a drag never moves a row across the pin.
import { useCallback, useState } from 'react'
import { Alert, Text, View } from 'react-native'
import Animated, {
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue
} from 'react-native-reanimated'
import { sortBotsBySidebarOrder, type BotHomeOwner } from '../../../src/shared/bots/bot-homes'
import { botGroupMemberBots } from '../../../src/shared/bots/bot-sidebar-entries'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import {
  LIST_FACE_INSET,
  LIST_FACE_SLOT,
  LIST_ROW_PADDING,
  ListGroup,
  SectionHeader
} from '../components/list/ListGroup'
import { DragReorderList } from '../components/reorder/DragReorderList'
import { setDragReorderScrollEnabled } from '../components/reorder/drag-reorder-scroll-lock'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerError } from '../platform/haptics/haptics'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botUpdate } from './bot-sheet-operations'
import { groupReorder } from './bot-group-operations'
import type { ListedHostBots } from './host-bot-listing'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import { MobileBotAvatar } from './MobileBotAvatar'
import { MobileBotFaceStack } from './MobileBotFaceStack'

const ROW_HEIGHT = 60
const FACE = LIST_FACE_SLOT

type Entry = Pick<BotHomeOwner, 'sidebarOrder' | 'createdAt'> & {
  key: string
  id: string
  name: string
  kind: 'bot' | 'group'
  pinned: boolean
  faces: { id: string; avatar: ReturnType<typeof mobileBotAvatarSource> }[]
}

/** The listing's bots and groups in their saved order, pinned ones first, as the Bots section
 *  lists them in Manual. */
export function botsReorderEntries(listing: ListedHostBots): Entry[] {
  const face = (bot: ListedHostBots['bots'][number]) => ({
    id: bot.id,
    avatar: mobileBotAvatarSource(bot)
  })
  const saved = sortBotsBySidebarOrder<Entry>([
    ...listing.bots.map((bot) => ({
      ...bot,
      key: `bot:${bot.id}`,
      kind: 'bot' as const,
      pinned: bot.pinnedAt !== undefined,
      faces: [face(bot)]
    })),
    ...(listing.groups ?? []).map((group) => ({
      ...group,
      key: `group:${group.id}`,
      kind: 'group' as const,
      pinned: group.pinnedAt !== undefined,
      faces: botGroupMemberBots(group, listing.bots).map(face)
    }))
  ])
  return pinnedFirst(saved)
}

/** Which rows are pinned, whatever their order. */
function pinnedKeys(entries: readonly Entry[]): string {
  return entries
    .filter((entry) => entry.pinned)
    .map((entry) => entry.key)
    .toSorted()
    .join('\n')
}

function pinnedFirst(entries: readonly Entry[]): Entry[] {
  return [...entries.filter((entry) => entry.pinned), ...entries.filter((entry) => !entry.pinned)]
}

/** `entries` in the order of `keys`; a row not in it (made since) leads, as a new row does. */
function orderByKeys(entries: readonly Entry[], keys: readonly string[]): Entry[] {
  const rank = new Map(keys.map((key, index) => [key, index]))
  return entries.toSorted((a, b) => (rank.get(a.key) ?? -1) - (rank.get(b.key) ?? -1))
}

/** The places these rows may take. The desktop numbers one list across every computer, so this
 *  computer's rows trade the places they already hold and a server's bots keep theirs; rows never
 *  placed (or sharing a place) are numbered from 0, as the desktop's first drop does. */
function orderSlots(entries: readonly Entry[]): number[] {
  const held = entries.flatMap((entry) =>
    typeof entry.sidebarOrder === 'number' ? [entry.sidebarOrder] : []
  )
  return held.length === entries.length && new Set(held).size === held.length
    ? held.toSorted((a, b) => a - b)
    : entries.map((_, index) => index)
}

export function MobileBotsReorderSheet({
  visible,
  onClose,
  client,
  listing
}: {
  visible: boolean
  onClose: () => void
  client: RpcClient | null
  /** The paired computer's bots: groups are its alone, and a relayed server's keep their own order. */
  listing: ListedHostBots | null
}) {
  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      fillAvailable
      contentScrollable={false}
      dragContentToDismiss={false}
    >
      {listing ? <Content client={client} listing={listing} onClose={onClose} /> : null}
    </BottomDrawer>
  )
}

function Content({
  client,
  listing,
  onClose
}: {
  client: RpcClient | null
  listing: ListedHostBots
  onClose: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  // The order a drop made, over the live listing until the host's catches up: rows made or deleted
  // meanwhile join or leave it. `pinned` is which rows were pinned when it dropped.
  const [dropped, setDropped] = useState<{ keys: readonly string[]; pinned: string } | null>(null)
  const live = botsReorderEntries(listing)
  const livePinned = pinnedKeys(live)
  // Once the host's order is the dropped one, the host's order shows again (and others' changes with
  // it); a pin or unpin since the drop also shows the host's, since the drop's parts no longer hold.
  const liveKeys = live.map((entry) => entry.key).join('\n')
  if (
    dropped &&
    (dropped.pinned !== livePinned ||
      orderByKeys(live, dropped.keys)
        .map((entry) => entry.key)
        .join('\n') === liveKeys)
  ) {
    setDropped(null)
  }
  const entries = pinnedFirst(dropped ? orderByKeys(live, dropped.keys) : live)
  const parts = [entries.filter((entry) => entry.pinned), entries.filter((entry) => !entry.pinned)]
  const scrollRef = useAnimatedRef<Animated.ScrollView>()
  const scrollOffsetY = useSharedValue(0)
  const scrollContentHeight = useSharedValue(0)
  const onScroll = useAnimatedScrollHandler((event) => {
    scrollOffsetY.value = event.contentOffset.y
  })
  // Toggled imperatively: a rerender during the drag rebuilds row gestures and can cancel it.
  const onDragActiveChange = useCallback(
    (active: boolean) => setDragReorderScrollEnabled(scrollRef, !active),
    [scrollRef]
  )
  const reorder = (pinned: boolean, keys: string[]) => {
    const part = live.filter((entry) => entry.pinned === pinned)
    const next = orderByKeys(part, keys)
    const slots = orderSlots(part)
    // Every row of the part is written: a second drop can land before the host's re-read says what
    // the first saved, and a full write leaves no two rows in one place.
    const moved = next.map((entry, index) => ({ entry, order: slots[index]! }))
    const others = entries.filter((entry) => entry.pinned !== pinned).map((entry) => entry.key)
    setDropped({ keys: pinned ? [...keys, ...others] : [...others, ...keys], pinned: livePinned })
    if (!client) {
      return
    }
    void Promise.all(
      moved.map(({ entry, order }) =>
        entry.kind === 'bot'
          ? botUpdate
              .request(
                client,
                { botId: entry.id, updates: { sidebarOrder: order } },
                { failWhenDisconnected: true }
              )
              .then(botUpdate.interpret)
          : groupReorder
              .request(
                client,
                { groupId: entry.id, sidebarOrder: order },
                { failWhenDisconnected: true }
              )
              .then(groupReorder.interpret)
      )
    ).catch((error: unknown) => {
      // The host's order stands; the list shows it again.
      setDropped(null)
      triggerError()
      Alert.alert(error instanceof Error ? error.message : String(error))
    })
  }
  return (
    <View style={styles.root}>
      <SheetHeader
        title={t('bots.section.reorderTitle', 'Reorder bots')}
        trailing={{ label: t('common.done', 'Done'), onPress: onClose }}
      />
      <Animated.ScrollView
        ref={scrollRef}
        style={styles.root}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
        onContentSizeChange={(_width, height) => {
          scrollContentHeight.value = height
        }}
      >
        {parts.map((part, index) =>
          part.length === 0 ? null : (
            <View key={index === 0 ? 'pinned' : 'rest'}>
              {index === 0 ? (
                <SectionHeader title={t('bots.row.pinned', 'Pinned')} first />
              ) : parts[0]!.length > 0 ? (
                <View style={styles.partGap} />
              ) : null}
              <ListGroup>
                <DragReorderList
                  items={part}
                  itemKey={(entry) => entry.key}
                  rowHeight={ROW_HEIGHT}
                  separatorInset={LIST_FACE_INSET}
                  scrollRef={scrollRef}
                  scrollOffsetY={scrollOffsetY}
                  scrollContentHeight={scrollContentHeight}
                  onDragActiveChange={onDragActiveChange}
                  onReorder={(keys) => reorder(index === 0, keys)}
                  renderRow={(entry) => (
                    <View style={styles.row}>
                      {entry.kind === 'group' ? (
                        <MobileBotFaceStack
                          faces={entry.faces}
                          slot={FACE}
                          ringColor={colors.sheetGroup}
                        />
                      ) : entry.faces[0] ? (
                        <MobileBotAvatar avatar={entry.faces[0].avatar} size={FACE} />
                      ) : (
                        <View style={styles.face} />
                      )}
                      <Text style={styles.name} numberOfLines={1}>
                        {entry.name}
                      </Text>
                    </View>
                  )}
                />
              </ListGroup>
            </View>
          )
        )}
      </Animated.ScrollView>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  root: { flex: 1 },
  // The drawer's own 16 pt side inset is the sheet's; the group sits on it.
  content: { paddingBottom: spacing.xl },
  row: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingLeft: LIST_ROW_PADDING
  },
  face: { width: FACE },
  partGap: { height: spacing.lg },
  name: { ...type.rowTitle, flex: 1, fontWeight: '500', color: colors.textPrimary }
}))
