import { memo, useState } from 'react'
import { ChevronUp, ListChecks } from 'lucide-react-native'
import {
  nativeChatCompletedTaskCount,
  nativeChatTaskLabel,
  type NativeChatTaskList
} from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { MotionSurface, Pressable, ScrollView, View } from '../../../../ui/primitives'
import { pressFillStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { toolType } from '../../transcript/tool-results/mobile-native-chat-tool-styles'
import { MobileNativeChatChecklist } from './MobileNativeChatTaskList'
import { nativeChatTaskListCopy } from './native-chat-task-list-copy'
import { TRAY_STRIP_CLASS, useTrayStripListClass } from './mobile-native-chat-tray-strip-styles'

const VISIBLE_ROWS = 6
// About six checklist rows, then the list scrolls.
const BODY_MAX_HEIGHT = VISIBLE_ROWS * (toolType(1).row.lineHeight + 4) + 4
const MAX_REMEMBERED = 64
// The strip remounts whenever the chat view does, so each conversation's choice lives here.
const openByConversation = new Map<string, boolean>()

function useConversationOpen(conversationKey: string): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => openByConversation.get(conversationKey) ?? false)
  const remember = (next: boolean): void => {
    openByConversation.delete(conversationKey)
    openByConversation.set(conversationKey, next)
    const oldest = openByConversation.keys().next().value
    if (openByConversation.size > MAX_REMEMBERED && oldest !== undefined) {
      openByConversation.delete(oldest)
    }
    setOpen(next)
  }
  return [open, remember]
}

function MobileNativeChatDockedTaskListImpl({
  list,
  conversationKey
}: {
  list: NativeChatTaskList
  conversationKey: string
}): React.JSX.Element {
  const stripList = useTrayStripListClass()
  const colors = useUiColors()
  const t = useMobileTranslation()
  const [open, setOpen] = useConversationOpen(conversationKey)
  const completed = nativeChatCompletedTaskCount(list)
  const copy = nativeChatTaskListCopy(t, { completed, total: list.tasks.length })
  const current = list.tasks.find((task) => task.status === 'in_progress')
  // Collapsed, the header names where the agent is; open, the checklist does.
  const lead = !open && current ? nativeChatTaskLabel(current) : copy.title
  return (
    <View className={stripList} testID="docked-task-list">
      <View className={TRAY_STRIP_CLASS.box}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`${lead}, ${copy.progress}`}
          hitSlop={4}
          onPress={() => setOpen(!open)}
        >
          {({ pressed }) => (
            <MotionSurface
              className={TRAY_STRIP_CLASS.header}
              style={pressFillStyle(pressed, colors.fillPressed)}
            >
              <Icon icon={ListChecks} size={16} color={colors.mutedForeground} />
              <Text
                variant="caption"
                weight="medium"
                numberOfLines={1}
                ellipsizeMode="tail"
                className="min-w-0 flex-1"
              >
                {lead}
              </Text>
              <Text variant="caption" tone="muted" className="tabular-nums">
                {`${completed}/${list.tasks.length}`}
              </Text>
              <View className={open ? 'rotate-180' : undefined}>
                <Icon icon={ChevronUp} size={16} color={colors.mutedForeground} />
              </View>
            </MotionSurface>
          )}
        </Pressable>
        {open ? (
          <ScrollView
            style={{ maxHeight: BODY_MAX_HEIGHT }}
            contentContainerClassName="px-3 pb-2"
            nestedScrollEnabled
          >
            <MobileNativeChatChecklist list={list} fontScale={1} />
            {list.explanation ? (
              <Text variant="caption" tone="muted" className="pt-1">
                {list.explanation}
              </Text>
            ) : null}
          </ScrollView>
        ) : null}
      </View>
    </View>
  )
}

export const MobileNativeChatDockedTaskList = memo(MobileNativeChatDockedTaskListImpl)
