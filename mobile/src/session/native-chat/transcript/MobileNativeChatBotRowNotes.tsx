import React from 'react'
import { View } from 'react-native'
import { ArrowRightLeft } from 'lucide-react-native'
import { tookOverLabel } from '../../../../../src/shared/native-chat/took-over-notice'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { mobileNativeChatRowId } from './viewport/mobile-native-chat-reading-place'
import { stylesSheet } from './messages/mobile-native-chat-message-styles'
import { MobileNativeChatDivider } from './MobileNativeChatDivider'
import { MOBILE_NATIVE_CHAT_GAP } from './projection/mobile-native-chat-row-gaps'
import { nativeChatNoticeCopy } from './notices/native-chat-notice-copy'
import { useThemedStyles } from '../../../theme/themed-styles'

/** Orca's first turn to a bot it just created, which the owner never typed. */
export function MobileNativeChatBotCreatedRow({
  rowId,
  fontScale
}: {
  rowId: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.row} testID={mobileNativeChatRowId(rowId)}>
      <MobileNativeChatDivider label={nativeChatNoticeCopy(t).botCreated} fontScale={fontScale} />
    </View>
  )
}

/** Orca's turn handing the bot a workspace: a divider naming it; any goal follows as the owner's words. */
export function MobileNativeChatTookOverRow({
  rowId,
  workspace,
  fontScale
}: {
  /** Left out when the goal follows in this same row. */
  rowId?: string
  workspace: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const goalBelow = rowId === undefined && { paddingBottom: MOBILE_NATIVE_CHAT_GAP.card }
  return (
    <View style={[styles.row, goalBelow]} testID={rowId ? mobileNativeChatRowId(rowId) : undefined}>
      <MobileNativeChatDivider
        label={tookOverLabel(workspace)}
        fontScale={fontScale}
        Icon={ArrowRightLeft}
      />
    </View>
  )
}
