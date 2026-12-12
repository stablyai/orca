import { useContext, useSyncExternalStore } from 'react'
import { Pressable } from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileForkIcon } from '../../../../components/icons/MobileForkIcon'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  MobileNativeChatForkContext,
  type MobileNativeChatForkOffer
} from '../../history/mobile-native-chat-fork-contract'

const BUTTON_SIZE = 24
const NO_SUBSCRIBE = () => () => {}

/** Fork, first under a finished reply; the row's fixed 24 pt boxes fit any phone, and ⋯ lists it too. */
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
      style={({ pressed }) => [styles.button, pressed && pressedStyle]}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={t('chat.message.forkFromResponse', 'Fork from this response')}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => fork.openSheet(message)}
    >
      <MobileForkIcon
        size={16}
        color={colors.textMuted}
        style={disabled ? styles.disabled : null}
      />
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  button: {
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    alignItems: 'center',
    justifyContent: 'center'
  },
  disabled: { opacity: 0.4 }
}))
