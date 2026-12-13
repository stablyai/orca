import { useContext } from 'react'
import { Pressable } from 'react-native'
import { Ellipsis } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  chatActionButton,
  chatActionEnd,
  chatActionIcon,
  chatActionStart,
  MobileSourceCopyButton
} from '../../../../components/code-presentation/MobileSourceCopyButton'
import { MobileNativeChatForkResponseButton } from './MobileNativeChatForkResponseButton'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'

/** Fork and copy, then ⋯ for the rest (time, select, fork again), under an agent's reply. */
export function MobileNativeChatResponseActions({
  message,
  copyText
}: {
  message: NativeChatMessage
  copyText: string
}): React.JSX.Element {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { openActions } = useContext(MobileNativeChatRowOverlaysContext)
  return (
    <>
      <MobileNativeChatForkResponseButton message={message} />
      {copyText.length > 0 ? (
        <MobileSourceCopyButton
          key={message.id}
          text={copyText}
          chatAction
          accessibilityLabel={t('chat.message.copyMessage', 'Copy message')}
        />
      ) : null}
      <Pressable
        style={({ pressed }) => [
          chatActionButton,
          copyText.length === 0 && chatActionStart,
          chatActionEnd,
          pressed && pressedStyle
        ]}
        accessibilityRole="button"
        accessibilityLabel={t('chat.message.moreActions', 'More actions')}
        onPress={() => openActions(message, 'press')}
      >
        <Ellipsis {...chatActionIcon} color={colors.textMuted} />
      </Pressable>
    </>
  )
}
