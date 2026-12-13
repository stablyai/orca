import { useContext, useSyncExternalStore } from 'react'
import { Pressable } from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  chatActionButton,
  chatActionIcon,
  chatActionStart
} from '../../../../components/code-presentation/MobileSourceCopyButton'
import { MobileForkIcon } from '../../../../components/icons/MobileForkIcon'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  MobileNativeChatForkContext,
  type MobileNativeChatForkOffer
} from '../../history/mobile-native-chat-fork-contract'

const NO_SUBSCRIBE = () => () => {}

/** Fork, first on a finished reply's icon column; ⋯ lists it too. */
export function MobileNativeChatForkResponseButton({
  message
}: {
  message: NativeChatMessage
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const fork = useContext(MobileNativeChatForkContext)
  const offer = useSyncExternalStore(
    fork?.subscribe ?? NO_SUBSCRIBE,
    (): MobileNativeChatForkOffer => fork?.offerFor(message) ?? 'hidden'
  )
  if (!fork || (offer !== 'available' && offer !== 'disabled')) {
    return null
  }
  // Disabled while the host is still asked, or while a fork from this chat opens.
  const disabled = offer === 'disabled'
  return (
    <Pressable
      style={({ pressed }) => [chatActionButton, chatActionStart, pressed && pressedStyle]}
      accessibilityRole="button"
      accessibilityLabel={t('chat.message.forkFromResponse', 'Fork from this response')}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => fork.openSheet(message)}
    >
      <MobileForkIcon
        size={chatActionIcon.size}
        color={colors.textMuted}
        style={disabled ? styles.disabled : null}
      />
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  disabled: { opacity: 0.4 }
}))
