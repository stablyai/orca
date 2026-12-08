import { useState } from 'react'
import { Text as NativeText } from 'react-native'
import { Archive, Check, MessageSquare, Plus, Users, X } from 'lucide-react-native'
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
import { radii, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { MotionSurface, Pressable, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'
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
  const { threadId, closedThreads, openRoom: onOpenRoom, closeThread: onCloseThread } = threads
  const colors = useUiColors()
  // The room list sheet keeps its own rows' look.
  const legacyColors = useMobileColors()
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
  const count = openRooms.length
  const countLabel = mobileTabCountLabel(t, count)
  const view = listing === 'closed' && closedRooms.length === 0 ? 'open' : listing
  return (
    // The session's former tab strip: the room you're in raised, the count and + as square cells.
    <View className="h-11 flex-row items-stretch border-t border-separator">
      <View className="min-w-0 flex-1 overflow-hidden border-r border-b-2 border-r-separator border-b-muted-foreground bg-fill">
        <Pressable
          className="flex-1"
          onPress={() => setListing('open')}
          accessibilityRole="button"
          accessibilityLabel={active.label}
          accessibilityHint={t('session.tabBar.hint', 'Shows all tabs')}
        >
          {({ pressed }) => (
            <MotionSurface
              className="flex-1 flex-row items-center gap-2 pr-2 pl-4"
              style={pressFillStyle(pressed, colors.fillPressed)}
            >
              <Icon icon={active.icon} size={16} color={colors.mutedForeground} />
              <Text
                variant="subhead"
                weight="semibold"
                className="min-w-0 shrink"
                numberOfLines={1}
              >
                {active.label}
              </Text>
            </MotionSurface>
          )}
        </Pressable>
      </View>
      <Pressable
        className="w-11 border-r border-separator"
        onPress={() => setListing('open')}
        accessibilityRole="button"
        accessibilityLabel={countLabel}
        accessibilityHint={t('session.tabBar.hint', 'Shows all tabs')}
      >
        {({ pressed }) => (
          <MotionSurface
            className="flex-1 items-center justify-center"
            style={pressFillStyle(pressed, colors.fillPressed)}
          >
            <View className="h-5 min-w-5 items-center justify-center rounded-sm border-2 border-foreground px-0.5">
              <Text variant="caption" weight="bold">
                {count}
              </Text>
            </View>
          </MotionSurface>
        )}
      </Pressable>
      <Pressable
        className="w-11"
        disabled={createDisabled}
        onPress={onNewThread}
        accessibilityRole="button"
        accessibilityLabel={newThread}
        accessibilityState={{ disabled: createDisabled }}
      >
        {({ pressed }) => (
          <MotionSurface
            className="flex-1 items-center justify-center"
            style={pressFillStyle(pressed, colors.fillPressed)}
          >
            <Icon
              icon={Plus}
              size={20}
              color={createDisabled ? colors.faintForeground : colors.foreground}
            />
          </MotionSurface>
        )}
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
                  leading={<MessageSquare size={16} color={legacyColors.textSecondary} />}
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
                const RoomIcon = room.icon
                const current = room.id === threadId
                const roomThreadId = room.id
                if (roomThreadId === undefined) {
                  return (
                    <ListRow
                      key="room"
                      title={room.label}
                      leading={<RoomIcon size={16} color={legacyColors.textSecondary} />}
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
                        <RoomIcon size={16} color={legacyColors.textSecondary} />
                      </View>
                      <NativeText style={styles.rowTitle} numberOfLines={1}>
                        {room.label}
                      </NativeText>
                      {current ? (
                        <Check size={17} color={legacyColors.textPrimary} strokeWidth={2.4} />
                      ) : null}
                    </Pressable>
                    <Pressable
                      style={({ pressed }) => [styles.closeButton, pressed && styles.cellPressed]}
                      accessibilityRole="button"
                      accessibilityLabel={t('session.tabsSheet.closeTab', 'Close {{title}}', {
                        title: room.label
                      })}
                      onPress={() => onCloseThread(roomThreadId)}
                    >
                      <X size={15} color={legacyColors.textMuted} strokeWidth={2.2} />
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
                  leading={<Archive size={16} color={legacyColors.textSecondary} />}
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

// The room list sheet's thread rows: the room and its Close as sibling buttons.
const stylesSheet = themedStyleSheet((colors) => ({
  cellPressed: { backgroundColor: colors.translucentFill },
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
