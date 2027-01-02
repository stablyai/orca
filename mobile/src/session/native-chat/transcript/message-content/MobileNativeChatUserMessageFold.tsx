import { useContext, useMemo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import {
  NATIVE_CHAT_USER_MESSAGE_MAX_UNFOLDED_LINES,
  nativeChatUserMessageFolds
} from '#shared/native-chat/transcript/folding/native-chat-user-message-fold'
import { chatStylesSheet } from '../../../../components/markdown/mobile-markdown-chat-ramp'
import { spacing, pressedStyle } from '../../../../theme/mobile-theme'
import { chatMetaType } from '../messages/mobile-native-chat-message-styles'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useSystemTextScale } from '../../../../theme/use-system-text-scale'
import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { MobileNativeChatLeaveTailContext } from '../viewport/mobile-native-chat-leave-tail-context'
import type { useMobileNativeChatFullMessage } from './MobileNativeChatFullContent'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

export function MobileNativeChatUserMessageFold({
  text,
  fontScale,
  open,
  onToggle,
  recovery,
  status,
  foldLines,
  children
}: {
  text: string
  fontScale: number
  // Keep disclosure in the transcript across row recycling.
  open: boolean
  onToggle: () => void
  recovery?: ReturnType<typeof useMobileNativeChatFullMessage>['recovery']
  status?: React.ReactNode
  /** Folds at this many lines instead of the chat's; measured, so short text never folds. */
  foldLines?: number
  children: React.ReactNode
}): React.JSX.Element {
  const markdownStyles = useThemedStyles(chatStylesSheet)
  const styles = useThemedStyles(stylesThemedSheet)
  const t = useMobileTranslation()
  const leaveTail = useContext(MobileNativeChatLeaveTailContext)
  const longText = useMemo(() => nativeChatUserMessageFolds(text), [text])
  const measured = longText || foldLines !== undefined
  const [height, setHeight] = useState<number | null>(null)
  const { textScale, lineSpacing } = useNativeChatProseText(fontScale, true)
  const clip =
    (foldLines ?? NATIVE_CHAT_USER_MESSAGE_MAX_UNFOLDED_LINES) *
    markdownStyles.paragraph.lineHeight *
    useSystemTextScale() *
    textScale *
    lineSpacing
  // Native clips measure at the folded height; use >= with rounding tolerance or expanding to measure would loop.
  const folds = measured && (height === null || height >= clip - 1)
  return (
    <>
      {measured ? (
        <View style={folds && !open ? { maxHeight: clip, overflow: 'hidden' } : undefined}>
          <View onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>{children}</View>
        </View>
      ) : (
        children
      )}
      {(!measured || height !== null) && (folds || recovery) ? (
        <Pressable
          style={({ pressed }) => [styles.toggle, pressed && pressedStyle]}
          onPress={() => {
            leaveTail?.(!open)
            onToggle()
            if (!open && recovery && recovery.load !== 'loading') {
              recovery.onPress()
            }
          }}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
        >
          <Text style={[styles.toggleText, chatMetaType(fontScale)]}>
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

const stylesThemedSheet = themedStyleSheet((colors) => ({
  toggle: {
    alignSelf: 'flex-end',
    paddingTop: spacing.xs
  },
  toggleText: {
    color: colors.chatForegroundStrong,
    fontWeight: '600'
  }
}))
