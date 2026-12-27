import { useContext } from 'react'
import { Text, View } from 'react-native'
import { GitFork } from 'lucide-react-native'
import { homeRotationReceiptLabels } from '../../../../../../src/shared/agent-session/journal/previous-home-note'
import type { NativeChatNoticeLook } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { DIVIDER_GLYPH, mobileNativeChatDividerStylesSheet } from '../MobileNativeChatDivider'
import { chatMetaType } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatForkedFromContext } from './mobile-native-chat-notice-context'
import { mobileNativeChatNoticeStylesSheet } from './mobile-native-chat-notice-styles'
import type { nativeChatNoticeCopy } from './native-chat-notice-copy'

export function MobileNativeChatSourceDivider({
  look,
  fontScale,
  copy
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'previous-home' | 'forked-from' }>
  fontScale: number
  copy: ReturnType<typeof nativeChatNoticeCopy>
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(mobileNativeChatNoticeStylesSheet)
  const dividerStyles = useThemedStyles(mobileNativeChatDividerStylesSheet)
  const openForkSource = useContext(MobileNativeChatForkedFromContext)
  const { sourceSessionId } = look
  const previous = look.kind === 'previous-home'
  const receipt = previous && look.receipt ? homeRotationReceiptLabels(look.receipt, t) : null
  const receiptText =
    receipt && receipt.length > 3
      ? [receipt.slice(0, 2), receipt.slice(2)].map((line) => line.join(' · ')).join('\n')
      : receipt?.join(' · ')
  const sourceName = previous
    ? t('bots.homeRotation.previous', 'Previous Home Chat')
    : look.sourceName
  const divider = (
    // No label on the row: it would replace the text and hide the source link from screen readers.
    <View style={dividerStyles.divider}>
      {!previous && (
        <GitFork size={DIVIDER_GLYPH * fontScale} color={colors.textMuted} strokeWidth={2} />
      )}
      <Text
        style={[dividerStyles.dividerLabel, dividerStyles.besideGlyph, chatMetaType(fontScale)]}
      >
        {receiptText && `${receiptText}\n`}
        {!previous && `${copy.forkedFrom} `}
        {openForkSource ? (
          <Text
            accessibilityRole="link"
            style={styles.dividerLink}
            onPress={() => openForkSource(sourceSessionId)}
          >
            {sourceName}
          </Text>
        ) : (
          sourceName
        )}
      </Text>
    </View>
  )
  return !previous && look.sourceKeepsSchedules ? (
    <View style={dividerStyles.boundary}>
      {divider}
      <Text style={[dividerStyles.sub, chatMetaType(fontScale)]}>{copy.forkedFromSchedules}</Text>
    </View>
  ) : (
    divider
  )
}
