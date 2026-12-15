import type { LucideIcon } from 'lucide-react-native'
import { View } from 'react-native'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { scaledTranscriptGlyphSize } from '../messages/mobile-native-chat-message-styles'
import { mobileNativeChatNoticeStylesSheet } from './mobile-native-chat-notice-styles'

/** A toned notice's mark, centred in the transcript's icon column. */
export function MobileNativeChatToneIcon({
  icon: Icon,
  color,
  fontScale
}: {
  icon: LucideIcon
  color: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(mobileNativeChatNoticeStylesSheet)
  return (
    <View style={styles.toneIcon}>
      <Icon size={scaledTranscriptGlyphSize(fontScale)} color={color} strokeWidth={2} />
    </View>
  )
}
