import type { RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import { Quote } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { MotionSurface, Pressable, View } from '../../../../ui/primitives'
import { pressFillStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import {
  DOCK_PILL_CLASS,
  DOCK_TAB_CLASS,
  DOCK_TAB_LINE_CLASS
} from '../../input/mobile-native-chat-dock-classes'
import { useMobileNativeChatSelectionQuote } from './use-mobile-native-chat-selection-quote'
import {
  appendNativeChatQuote,
  formatNativeChatQuote
} from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'

// A mouse press would clear the selection, and with it the tab, before the click lands; desktop's offer does the same.
const KEEP_SELECTION_PROPS = {
  onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault()
}

/** Offers the agent-reply passage the user selected as a quote, on the composer's top edge like the goal strip. */
export function MobileNativeChatQuoteTab({
  value,
  onChangeText,
  fieldRef
}: {
  /** The composer's draft, which the quote goes after as desktop's Add to chat puts it. */
  value: string
  onChangeText: (text: string) => void
  fieldRef: RefObject<TextInputInstance | null>
}): React.JSX.Element | null {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const quote = useMobileNativeChatSelectionQuote()
  if (quote === null) {
    return null
  }
  const label = t('chat.selectionQuote.action', 'Quote')
  return (
    <View className={DOCK_TAB_CLASS} testID="selection-quote-tab" {...KEEP_SELECTION_PROPS}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={t(
          'chat.selectionQuote.hint',
          'Adds the selected text to your message as a quote'
        )}
        onPress={() => {
          onChangeText(appendNativeChatQuote(value, formatNativeChatQuote(quote)))
          // In the tap itself: iOS opens the keyboard only for a focus the gesture made.
          fieldRef.current?.focus()
        }}
      >
        {({ pressed }) => (
          <MotionSurface
            className={DOCK_TAB_LINE_CLASS}
            style={pressFillStyle(pressed, colors.fillPressed)}
          >
            <Icon icon={Quote} size={16} color={colors.mutedForeground} />
            <Text
              variant="caption"
              tone="muted"
              numberOfLines={1}
              ellipsizeMode="tail"
              className="min-w-0 flex-1"
            >
              {quote.replace(/\s+/g, ' ')}
            </Text>
            <View className={DOCK_PILL_CLASS}>
              <Text variant="subhead" weight="semibold">
                {label}
              </Text>
            </View>
          </MotionSurface>
        )}
      </Pressable>
    </View>
  )
}
