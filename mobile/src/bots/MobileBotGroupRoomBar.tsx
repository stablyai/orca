import { Fragment, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Archive, Check, MessageSquare, Plus, Users, X } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { glassSurface } from '../components/glass/glass-surface'
import {
  NAV_BAR_BUTTON_SIZE,
  NavBarButton,
  NavBarButtonGroup
} from '../components/nav-bar/NavBarButton'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import {
  LIST_LEADING_INSET,
  LIST_LEADING_SLOT,
  LIST_ROW_PADDING,
  ListGroup,
  ListRow
} from '../components/list/ListGroup'
import { feedback, layout, radii, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { mobileTabCountLabel } from '../session/tabs/mobile-tab-count-label'
import type { MobileBotGroupThreadsState } from './use-closed-bot-group-threads'
import type { BotGroup } from '#shared/bots/groups/bot-group'

/** A group's rooms: the one you're in with the count of them all, and + for a new thread. The original room comes first, then each open thread as the desktop opened them. */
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
  const { threadId, closedThreads, openRoom: onOpenRoom, closeThread: onCloseThread } = threads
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
      <Pressable
        style={({ pressed }) => [styles.room, pressed && styles.pressed]}
        onPress={() => setListing('open')}
        accessibilityRole="button"
        accessibilityLabel={`${active.label}, ${countLabel}`}
        accessibilityHint={t('session.tabBar.hint', 'Shows all tabs')}
      >
        <ActiveIcon size={18} color={colors.textPrimary} />
        <Text style={styles.title} numberOfLines={1}>
          {active.label}
        </Text>
        <View style={styles.countBox}>
          <Text style={styles.countText}>{count}</Text>
        </View>
      </Pressable>
      <NavBarButtonGroup>
        <NavBarButton
          icon={Plus}
          disabled={createDisabled}
          onPress={onNewThread}
          accessibilityLabel={newThread}
        />
      </NavBarButtonGroup>
      <BottomDrawer
        visible={view !== null}
        onClose={() => setListing(null)}
        scrollResetKey={view}
        dragContentToDismiss
      >
        {view === 'closed' ? (
          <Fragment key="closed">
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
                  leading={<MessageSquare size={22} color={colors.textPrimary} strokeWidth={1.8} />}
                  onPress={() => {
                    onOpenRoom(room.id)
                    setListing(null)
                  }}
                />
              ))}
            </ListGroup>
          </Fragment>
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
                      leading={<Icon size={22} color={colors.textPrimary} strokeWidth={1.8} />}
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
                      style={({ pressed }) => [styles.threadSelect, pressed && styles.pressedFill]}
                      accessibilityRole="radio"
                      accessibilityLabel={room.label}
                      accessibilityState={{ checked: current, selected: current }}
                      aria-checked={current}
                      onPress={() => {
                        onOpenRoom(roomThreadId)
                        setListing(null)
                      }}
                    >
                      <View style={styles.rowLeading}>
                        <Icon size={22} color={colors.textPrimary} strokeWidth={1.8} />
                      </View>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {room.label}
                      </Text>
                      {current ? (
                        <Check size={17} color={colors.textPrimary} strokeWidth={2.4} />
                      ) : null}
                    </Pressable>
                    <Pressable
                      style={({ pressed }) => [styles.closeButton, pressed && styles.pressedFill]}
                      accessibilityRole="button"
                      accessibilityLabel={t('session.tabsSheet.closeTab', 'Close {{title}}', {
                        title: room.label
                      })}
                      onPress={() => onCloseThread(roomThreadId)}
                    >
                      <X size={18} color={colors.textMuted} strokeWidth={2} />
                    </Pressable>
                  </View>
                )
              })}
            </ListGroup>
            {closedRooms.length > 0 ? (
              <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.laterGroup}>
                <ListRow
                  title={closedThreadsLabel}
                  value={String(closedRooms.length)}
                  leading={<Archive size={22} color={colors.textPrimary} strokeWidth={1.8} />}
                  navigates
                  onPress={() => setListing('closed')}
                />
              </ListGroup>
            ) : null}
          </>
        )}
      </BottomDrawer>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: layout.screenInset,
    paddingVertical: spacing.xs
  },
  room: {
    flex: 1,
    minWidth: 0,
    minHeight: NAV_BAR_BUTTON_SIZE,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.button,
    ...glassSurface('bar', scheme, {
      backgroundColor: colors.sheetGroup,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.composerBorder
    })
  },
  title: { ...type.button, flex: 1, minWidth: 0, color: colors.textPrimary },
  pressed: { opacity: feedback.pressedOpacity },
  pressedFill: { backgroundColor: colors.translucentFill },
  countBox: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: 4,
    borderRadius: 7,
    borderWidth: 2,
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
    minHeight: 56,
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
    minHeight: 56,
    marginRight: spacing.xs,
    borderRadius: radii.button,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
