import { StyleSheet, Text, View } from 'react-native'
import { Plus } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  COMPOSER_LINE_HEIGHT,
  MESSAGE_PADDING_VERTICAL,
  composerInputStylesSheet
} from '../../../components/composer-input/composer-input-styles'
import { MobileDictationMicIcon } from '../../../dictation/MobileDictationLiveControls'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { mobileNativeChatComposerStylesSheet } from './field/mobile-native-chat-composer-styles'

/** The idle composer's look where it will stand, before its chat is known. A picture: it takes no taps. */
export function MobileNativeChatComposerPlaceholder(): React.JSX.Element {
  const inputStyles = useThemedStyles(composerInputStylesSheet)
  const composerStyles = useThemedStyles(mobileNativeChatComposerStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  return (
    <View
      style={[composerStyles.composerInset, { marginBottom: insets.bottom }]}
      pointerEvents="none"
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      testID="native-chat-composer-placeholder"
    >
      <View style={inputStyles.pillBox}>
        <View style={inputStyles.controlButton}>
          <Plus size={19} color={colors.textPrimary} strokeWidth={2} />
        </View>
        <Text
          numberOfLines={1}
          style={[inputStyles.messageText, styles.text, { color: colors.textMuted }]}
        >
          {t('chat.composer.askAnything', 'Ask anything')}
        </Text>
        <View style={inputStyles.controlButton}>
          <MobileDictationMicIcon active={false} processing={false} micSize={19} micStroke={2} />
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  // One line exactly, so it centres on the row as the pill's own placeholder does.
  text: { flex: 1, minHeight: COMPOSER_LINE_HEIGHT + 2 * MESSAGE_PADDING_VERTICAL }
})
