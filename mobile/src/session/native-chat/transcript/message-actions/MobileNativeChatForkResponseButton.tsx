import { useContext, useSyncExternalStore } from 'react'
import { Pressable, useWindowDimensions } from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileForkIcon } from '../../../../components/icons/MobileForkIcon'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  MobileNativeChatForkContext,
  type MobileNativeChatForkOffer
} from '../../history/use-mobile-native-chat-fork'

const BUTTON_SIZE = 24
const NO_SUBSCRIBE = () => () => {}
// Fork, copy, read aloud and ⋯: four 24 pt boxes 24 pt apart, inside the row's 16 pt side padding.
const INLINE_MIN_WIDTH = 4 * BUTTON_SIZE + 3 * spacing.xl + 2 * spacing.lg

/** Fork under a finished reply; on a screen too narrow for the whole row it stays only in ⋯. */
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
  const fits = useWindowDimensions().width >= INLINE_MIN_WIDTH
  if (!fork || !fits || (offer !== 'available' && offer !== 'disabled')) {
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
