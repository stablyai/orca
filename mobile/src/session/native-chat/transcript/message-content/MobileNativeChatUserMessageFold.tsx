import { useMemo, useState } from 'react'
import { View } from 'react-native'
import {
  NATIVE_CHAT_USER_MESSAGE_MAX_UNFOLDED_LINES,
  nativeChatUserMessageFolds
} from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-user-message-fold'
import { chatStylesSheet } from '../../../../components/markdown/mobile-markdown-chat-ramp'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { Pressable } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { transcriptPressed } from '../messages/mobile-native-chat-message-styles'
import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import type { useMobileNativeChatFullMessage } from './MobileNativeChatFullContent'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

export function MobileNativeChatUserMessageFold({
  text,
  fontScale,
  open,
  onToggle,
  recovery,
  status,
  children
}: {
  text: string
  fontScale: number
  // Keep disclosure in the transcript across row recycling.
  open: boolean
  onToggle: () => void
  recovery?: ReturnType<typeof useMobileNativeChatFullMessage>['recovery']
  status?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const markdownStyles = useThemedStyles(chatStylesSheet)
  const t = useMobileTranslation()
  const longText = useMemo(() => nativeChatUserMessageFolds(text), [text])
  const [height, setHeight] = useState<number | null>(null)
  const { textScale, lineSpacing } = useNativeChatProseText(fontScale, true)
  const clip =
    NATIVE_CHAT_USER_MESSAGE_MAX_UNFOLDED_LINES *
    markdownStyles.paragraph.lineHeight *
    textScale *
    lineSpacing
  // Native clips measure at the folded height; use >= with rounding tolerance or expanding to measure would loop.
  const folds = longText && (height === null || height >= clip - 1)
  return (
    <>
      {longText ? (
        <View style={folds && !open ? { maxHeight: clip, overflow: 'hidden' } : undefined}>
          <View onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>{children}</View>
        </View>
      ) : (
        children
      )}
      {(!longText || height !== null) && (folds || recovery) ? (
        // Paper's small tertiary button, drawn here so it keeps its expanded state.
        <Pressable
          className="h-8 justify-center self-end"
          style={({ pressed }) => pressed && transcriptPressed}
          onPress={() => {
            onToggle()
            if (!open && recovery && recovery.load !== 'loading') {
              recovery.onPress()
            }
          }}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
        >
          <Text variant="subhead" weight="semibold" tone="brand">
            {open
              ? t('chat.nativeChatUserMessageFold.showLess', 'Show less')
              : recovery?.load === 'failed'
                ? t('chat.nativeChatUserMessageFold.loadFailed', 'Retry full message')
                : t('chat.nativeChatUserMessageFold.showFullMessage', 'Show full message')}
          </Text>
        </Pressable>
      ) : null}
      {!recovery || (open && recovery.load === 'failed') ? status : null}
    </>
  )
}
