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

/** Whether a finished reply offers Fork; the row reads it to know which action comes first. */
export function useMobileNativeChatForkOffer(
  message: NativeChatMessage
): MobileNativeChatForkOffer {
  const fork = useContext(MobileNativeChatForkContext)
  return useSyncExternalStore(
    fork?.subscribe ?? NO_SUBSCRIBE,
    (): MobileNativeChatForkOffer => fork?.offerFor(message) ?? 'hidden'
  )
}

export function isMobileNativeChatForkShown(offer: MobileNativeChatForkOffer): boolean {
  return offer === 'available' || offer === 'disabled'
}

/** Fork, first under a finished reply; ⋯ lists it too. */
export function MobileNativeChatForkResponseButton({
  message,
  offer
}: {
  message: NativeChatMessage
  offer: MobileNativeChatForkOffer
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const fork = useContext(MobileNativeChatForkContext)
  if (!fork || !isMobileNativeChatForkShown(offer)) {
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
