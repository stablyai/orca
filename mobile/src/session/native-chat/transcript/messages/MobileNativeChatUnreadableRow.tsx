import { CircleAlert } from 'lucide-react-native'
import { useContext } from 'react'
import { View } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  MobileNativeChatListedTimeContext,
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from '../kit/MobileNativeChatNotificationRow'
import { mobileNativeChatRowId } from '../viewport/mobile-native-chat-reading-place'
import { stylesSheet } from './mobile-native-chat-message-styles'

/** What a message that cannot be drawn leaves. */
export function MobileNativeChatUnreadableLine({ fontScale }: { fontScale: number }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.row}>
      <MobileNativeChatNotificationRow
        dimmed
        leading={<CircleAlert size={NOTIFICATION_MARK} color={colors.textMuted} />}
        title={t('components.rowBoundary.message', 'Can’t show this message')}
        fontScale={fontScale}
      />
    </View>
  )
}

/** That line with the row's own tag and gap, so the chat around it keeps its place. */
export function MobileNativeChatUnreadableRow({
  rowKey,
  rowGap = 0,
  fontScale
}: {
  rowKey: string
  rowGap?: number
  fontScale: number
}) {
  const gap = useContext(MobileNativeChatListedTimeContext) ? 0 : rowGap
  return (
    <View testID={mobileNativeChatRowId(rowKey)} style={gap > 0 ? { paddingTop: gap } : undefined}>
      <MobileNativeChatUnreadableLine fontScale={fontScale} />
    </View>
  )
}
