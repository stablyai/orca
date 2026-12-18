import { Text } from 'react-native'
import { composerInputStylesSheet } from '../../../../components/composer-input/composer-input-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { mobileNativeChatComposerStylesSheet } from './mobile-native-chat-composer-styles'

/**
 * The idle pill's placeholder, held to one line: an empty field sizes itself to its placeholder, so a
 * long one would wrap past the pill's edge. The field carries the text as its label.
 */
export function MobileNativeChatComposerPillPlaceholder({ text }: { text: string }) {
  const inputStyles = useThemedStyles(composerInputStylesSheet)
  const styles = useThemedStyles(mobileNativeChatComposerStylesSheet)
  return (
    <Text numberOfLines={1} style={[inputStyles.messageText, styles.pillPlaceholder]} aria-hidden>
      {text}
    </Text>
  )
}
