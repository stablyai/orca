import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Archive, Check, MessageSquare, Plus, RefreshCw, Users, X } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import {
  LIST_LEADING_INSET,
  LIST_LEADING_SLOT,
  LIST_ROW_PADDING,
  ListGroup,
  ListRow
} from '../components/list/ListGroup'
import { feedback, radii, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { mobileTabCountLabel } from '../session/tabs/mobile-tab-count-label'
import type { MobileBotGroupThreadsState } from './use-closed-bot-group-threads'
import type { BotGroup } from '../../../src/shared/bots/bot-group'

/** A group's rooms as the session's old tab bar drew tabs: the room you're in, the count of rooms, and +
 *  for a new thread. The original room comes first, then each open thread as the desktop opened them. */
export function MobileBotGroupRoomBar({
  group,
  threads,
  createDisabled,
  onNewThread
}: {
  group: Pick<BotGroup, 'name' | 'threads'>
  threads: MobileBotGroupThreadsState
  createDisabled: boolean
  onNewThread: () => void
}) {
  const {
    threadId,
    closedThreads,
    ready: closedThreadsReady,
    loadFailed: closedThreadsLoadFailed,
    retry: onRetryClosedThreads,
    openRoom: onOpenRoom,
    closeThread: onCloseThread
  } = threads
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [listing, setListing] = useState<'open' | 'closed' | null>(null)
  const groupLabel = group.name || t('bots.groups.group', 'Group')
  const newThread = t('bots.groups.newThreadTab', 'New thread')
  const closedThreadsLabel = t('bots.groups.closedThreads', 'Closed threads')
  const threadRooms = (group.threads ?? []).map((thread) => ({
    id: thread.id,
    label: thread.title ?? newThread,
    icon: MessageSquare
  }))
  const closedRooms = threadRooms.filter(
    (room) => room.id !== threadId && closedThreads.has(room.id)
  )
  const listedOpenThreads = threadRooms.filter(
    (room) => room.id === threadId || !closedThreads.has(room.id)
  )
  const activeThreadListed = !threadId || listedOpenThreads.some((room) => room.id === threadId)
  const openRooms: { id: string | undefined; label: string; icon: typeof Users }[] = [
    { id: undefined, label: groupLabel, icon: Users },
    ...listedOpenThreads,
    // A thread just made shows before the read that lists it lands.
    ...(threadId && !activeThreadListed
      ? [{ id: threadId, label: newThread, icon: MessageSquare }]
      : [])
  ]
  const active = openRooms.find((room) => room.id === threadId) ?? openRooms[0]!
  const ActiveIcon = active.icon
  const count = openRooms.length
  const countLabel = mobileTabCountLabel(t, count)
  const view = listing === 'closed' && closedRooms.length === 0 ? 'open' : listing
  return (
    <View style={styles.bar}>
      <View style={styles.tabCell}>
        <Pressable
          style={({ pressed }) => [styles.tabPress, pressed && styles.cellPressed]}
          onPress={() => setListing('open')}
          accessibilityRole="button"
          accessibilityLabel={active.label}
          accessibilityHint={t('session.tabBar.hint', 'Shows all tabs')}
        >
          <View style={styles.tabContent}>
            <ActiveIcon size={14} color={colors.textSecondary} />
            <Text style={styles.title} numberOfLines={1}>
              {active.label}
            </Text>
          </View>
        </Pressable>
      </View>
      <Pressable
        style={({ pressed }) => [styles.sideCell, pressed && styles.cellPressed]}
        onPress={() => setListing('open')}
        accessibilityRole="button"
        accessibilityLabel={countLabel}
        accessibilityHint={t('session.tabBar.hint', 'Shows all tabs')}
      >
        <View style={styles.countBox}>
          <Text style={styles.countText}>{count}</Text>
        </View>
      </Pressable>
      <Pressable
        style={({ pressed }) => [
          styles.sideCell,
          styles.lastCell,
          pressed && styles.cellPressed,
          createDisabled && styles.cellDisabled
        ]}
        disabled={createDisabled}
        onPress={onNewThread}
        accessibilityRole="button"
        accessibilityLabel={newThread}
        accessibilityState={{ disabled: createDisabled }}
      >
        <Plus size={18} color={colors.textPrimary} strokeWidth={2.2} />
      </Pressable>
      <BottomDrawer
        visible={view !== null}
        onClose={() => setListing(null)}
        scrollResetKey={view}
        dragContentToDismiss
      >
        {view === 'closed' ? (
          <>
            <SheetHeader
              title={closedThreadsLabel}
              onBack={{
                label: t('common.back', 'Back'),
                onPress: () => setListing('open')
              }}
            />
            <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.titledGroup}>
              {closedRooms.map((room) => (
                <ListRow
                  key={room.id}
                  title={room.label}
                  leading={<MessageSquare size={16} color={colors.textSecondary} />}
                  onPress={() => {
                    onOpenRoom(room.id)
                    setListing(null)
                  }}
                />
              ))}
            </ListGroup>
          </>
        ) : (
          <>
            <SheetHeader title={groupLabel} />
            <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.titledGroup}>
              {openRooms.map((room) => {
                const Icon = room.icon
                const current = room.id === threadId
                const roomThreadId = room.id
                if (roomThreadId === undefined) {
                  return (
                    <ListRow
                      key="room"
                      title={room.label}
                      leading={<Icon size={16} color={colors.textSecondary} />}
                      selected={current ? true : undefined}
                      onPress={() => {
                        onOpenRoom(undefined)
                        setListing(null)
                      }}
                    />
                  )
                }
                // Sibling buttons keep TalkBack and VoiceOver able to reach both the room and Close.
                return (
                  <View key={roomThreadId} style={styles.threadRow}>
                    <Pressable
                      style={({ pressed }) => [styles.threadSelect, pressed && styles.cellPressed]}
                      accessibilityRole="radio"
                      accessibilityLabel={room.label}
                      accessibilityState={{ checked: current, selected: current }}
                      onPress={() => {
                        onOpenRoom(roomThreadId)
                        setListing(null)
                      }}
                    >
                      <View style={styles.rowLeading}>
                        <Icon size={16} color={colors.textSecondary} />
                      </View>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {room.label}
                      </Text>
                      {current ? (
                        <Check size={17} color={colors.textPrimary} strokeWidth={2.4} />
                      ) : null}
                    </Pressable>
                    <Pressable
                      style={({ pressed }) => [
                        styles.closeButton,
                        pressed && styles.cellPressed,
                        !closedThreadsReady && styles.cellDisabled
                      ]}
                      disabled={!closedThreadsReady}
                      accessibilityRole="button"
                      accessibilityLabel={t('session.tabsSheet.closeTab', 'Close {{title}}', {
                        title: room.label
                      })}
                      accessibilityState={{ disabled: !closedThreadsReady }}
                      onPress={() => onCloseThread(roomThreadId)}
                    >
                      <X size={15} color={colors.textMuted} strokeWidth={2.2} />
                    </Pressable>
                  </View>
                )
              })}
            </ListGroup>
            {closedRooms.length > 0 || closedThreadsLoadFailed ? (
              <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.laterGroup}>
                {closedThreadsLoadFailed ? (
                  <ListRow
                    title={t('common.retry', 'Retry')}
                    subtitle={closedThreadsLabel}
                    leading={<RefreshCw size={16} color={colors.textSecondary} />}
                    onPress={onRetryClosedThreads}
                  />
                ) : null}
                {closedRooms.length > 0 ? (
                  <ListRow
                    title={closedThreadsLabel}
                    value={String(closedRooms.length)}
                    leading={<Archive size={16} color={colors.textSecondary} />}
                    navigates
                    onPress={() => setListing('closed')}
                  />
                ) : null}
              </ListGroup>
            ) : null}
          </>
        )}
      </BottomDrawer>
    </View>
  )
}

// The session's former tab strip: the room you're in raised, the count and + as square cells.
const stylesSheet = themedStyleSheet((colors) => ({
  bar: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'stretch',
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle
  },
  tabCell: {
    flex: 1,
    minWidth: 0,
    backgroundColor: colors.bgRaised,
    borderBottomWidth: 2,
    borderBottomColor: colors.textSecondary,
    borderRightWidth: 1,
    borderRightColor: colors.borderSubtle,
    overflow: 'hidden'
  },
  tabPress: {
    flex: 1,
    justifyContent: 'center',
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm
  },
  tabContent: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: 14,
    fontWeight: '600',
    color: colors.textPrimary
  },
  sideCell: {
    width: 46,
    alignItems: 'center',
    justifyContent: 'center',
    borderRightWidth: 1,
    borderRightColor: colors.borderSubtle
  },
  lastCell: { borderRightWidth: 0 },
  cellPressed: { backgroundColor: colors.translucentFill },
  cellDisabled: { opacity: feedback.disabledOpacity },
  countBox: {
    minWidth: 19,
    height: 19,
    paddingHorizontal: 3,
    borderRadius: 6,
    borderWidth: 1.8,
    borderColor: colors.textPrimary,
    alignItems: 'center',
    justifyContent: 'center'
  },
  countText: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.textPrimary,
    fontVariant: ['tabular-nums']
  },
  titledGroup: { marginTop: spacing.lg },
  laterGroup: { marginTop: spacing.md },
  threadRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'stretch'
  },
  threadSelect: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingLeft: LIST_ROW_PADDING,
    paddingRight: spacing.xs,
    paddingVertical: spacing.sm
  },
  rowLeading: {
    minWidth: LIST_LEADING_SLOT,
    alignItems: 'center',
    justifyContent: 'center'
  },
  rowTitle: {
    ...type.rowTitle,
    flex: 1,
    minWidth: 0,
    fontWeight: '400',
    color: colors.textPrimary
  },
  closeButton: {
    width: 44,
    minHeight: 48,
    marginRight: spacing.xs,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
