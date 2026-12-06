import { useState } from 'react'
import { MessageSquare, Plus, Users } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { MotionSurface, Pressable, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'
import { mobileTabCountLabel } from '../session/tabs/mobile-tab-count-label'
import type { BotGroup } from '../../../src/shared/bots/bot-group'

/** A group's rooms as the session's old tab bar drew tabs: the room you're in, the count of rooms, and +
 *  for a new thread. The original room comes first, then each thread as the desktop opened them. */
export function MobileBotGroupRoomBar({
  group,
  threadId,
  createDisabled,
  onOpenRoom,
  onNewThread
}: {
  group: Pick<BotGroup, 'name' | 'threads'>
  threadId: string | undefined
  createDisabled: boolean
  onOpenRoom: (threadId: string | undefined) => void
  onNewThread: () => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const [listing, setListing] = useState(false)
  const newThread = t('bots.groups.newThreadTab', 'New thread')
  const rooms = [
    { id: undefined, label: group.name, icon: Users },
    ...(group.threads ?? []).map((thread) => ({
      id: thread.id,
      label: thread.title ?? newThread,
      icon: MessageSquare
    }))
  ]
  const listed = rooms.find((room) => room.id === threadId)
  // A thread just made shows before the read that lists it lands.
  const active = listed ?? { id: threadId, label: newThread, icon: MessageSquare }
  const count = rooms.length + (listed ? 0 : 1)
  const countLabel = mobileTabCountLabel(t, count)
  return (
    // The session's former tab strip: the room you're in raised, the count and + as square cells.
    <View className="h-11 flex-row items-stretch border-t border-separator">
      <View className="min-w-0 flex-1 overflow-hidden border-r border-b-2 border-r-separator border-b-muted-foreground bg-fill">
        <Pressable
          className="flex-1"
          onPress={() => setListing(true)}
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
        onPress={() => setListing(true)}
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
      <ActionSheetModal
        visible={listing}
        title={group.name}
        actions={rooms.map((room) => ({
          id: room.id ?? 'room',
          label: room.label,
          icon: room.icon,
          checked: room.id === threadId,
          onPress: () => onOpenRoom(room.id)
        }))}
        onClose={() => setListing(false)}
      />
    </View>
  )
}
