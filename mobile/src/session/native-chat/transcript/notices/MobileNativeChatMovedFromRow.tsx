import { useContext } from 'react'
import { View } from 'react-native'
import { Info } from 'lucide-react-native'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import type { MobileNativeChatCardAction } from '../kit/MobileNativeChatCardButton'
import { MobileNativeChatDivider } from '../MobileNativeChatDivider'
import { MobileNativeChatNoticeCard } from './MobileNativeChatNoticeCard'
import { MobileNativeChatNoticeContext } from './mobile-native-chat-notice-context'
import { mobileNativeChatNoticeStylesSheet } from './mobile-native-chat-notice-styles'
import { nativeChatNoticeCopy } from './native-chat-notice-copy'
import { nativeChatOrcaStopSay } from './native-chat-orca-stop-copy'

export function mobileNativeChatContinueAction(
  onPress: () => void,
  t: Translate
): MobileNativeChatCardAction {
  return {
    label: t('common.continue', 'Continue'),
    onPress,
    accessibilityHint: t(
      'chat.interruptedContinue.explanation',
      'Continue, and the agent first checks whether its last step finished.'
    )
  }
}

/** The line after the history a moved chat brought along, and Continue when its reply waits. */
export function MobileNativeChatMovedFromRow({
  computer,
  fontScale,
  onLongPress
}: {
  computer: string
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(mobileNativeChatNoticeStylesSheet)
  const t = useMobileTranslation()
  const { continuation } = useContext(MobileNativeChatNoticeContext)
  const divider = (
    <MobileNativeChatDivider
      label={`${nativeChatNoticeCopy(t).movedFrom} ${computer}`}
      fontScale={fontScale}
    />
  )
  return continuation?.offeredAfterMove && continuation.offeredTurnItemId !== null ? (
    <View style={styles.offerUnderDivider}>
      {divider}
      <MobileNativeChatNoticeCard
        icon={Info}
        tone="neutral"
        text={nativeChatOrcaStopSay(t)('move')}
        action={mobileNativeChatContinueAction(continuation.continueNow, t)}
        fontScale={fontScale}
        onLongPress={onLongPress}
      />
    </View>
  ) : (
    divider
  )
}
