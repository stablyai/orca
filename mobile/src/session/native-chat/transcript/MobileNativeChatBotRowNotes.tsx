import React from 'react'
import { View } from 'react-native'
import { tookOverLabel } from '../../../../../src/shared/native-chat/took-over-notice'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { mobileNativeChatRowId } from './viewport/mobile-native-chat-reading-place'
import { stylesSheet } from './messages/mobile-native-chat-message-styles'
import { GitFork, Sparkles } from 'lucide-react-native'
import { MobileNativeChatCapsule, MobileNativeChatCapsules } from './kit/MobileNativeChatCapsule'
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
      <MobileNativeChatCapsules boundary>
        <MobileNativeChatCapsule
          icon={Sparkles}
          label={nativeChatNoticeCopy(t).botCreated}
          fontScale={fontScale}
        />
      </MobileNativeChatCapsules>
    </View>
  )
}

/** Orca's turn handing the bot a workspace: a divider naming it; any goal follows as the owner's words. */
export function MobileNativeChatTookOverRow({
  rowId,
  workspace,
  fontScale
}: {
  rowId?: string
  workspace: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.row} testID={rowId ? mobileNativeChatRowId(rowId) : undefined}>
      <MobileNativeChatCapsules boundary>
        <MobileNativeChatCapsule
          icon={GitFork}
          label={tookOverLabel(workspace)}
          fontScale={fontScale}
        />
      </MobileNativeChatCapsules>
    </View>
  )
}
