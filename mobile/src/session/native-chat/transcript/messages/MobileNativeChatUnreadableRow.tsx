import { CircleAlert } from 'lucide-react-native'
import { useContext } from 'react'
import { View } from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  MobileNativeChatListedTimeContext,
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from '../kit/MobileNativeChatNotificationRow'
import type { MobileNativeChatRowLookups } from '../projection/use-mobile-native-chat-row-props'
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
  message,
  index,
  lookups,
  fontScale
}: {
  message: NativeChatMessage
  index: number
  lookups: MobileNativeChatRowLookups
  fontScale: number
}) {
  const listed = useContext(MobileNativeChatListedTimeContext)
  const gap = listed ? 0 : (lookups.resolveTurnRow(index, message).rowGap ?? 0)
  return (
    <View
      testID={mobileNativeChatRowId(lookups.rowKeyOf(message))}
      style={gap > 0 ? { paddingTop: gap } : undefined}
    >
      <MobileNativeChatUnreadableLine fontScale={fontScale} />
    </View>
  )
}
