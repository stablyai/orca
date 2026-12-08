import { useContext } from 'react'
import { Pressable, View } from 'react-native'
import { Undo2 } from '../../../../components/icons/app-icons'
import { paddedIconButton } from '../../../../components/code-presentation/MobileSourceCopyButton'
import { MobileNativeChatRewindContext } from './mobile-native-chat-rewind-context'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'

/** Desktop's "Rewind to here" beside a user row's Copy; renders nothing where the chat can't rewind to it. */
export function MobileNativeChatRewindButton({ itemId }: { itemId: string }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const rewind = useContext(MobileNativeChatRewindContext)
  const { openRewind } = useContext(MobileNativeChatRowOverlaysContext)
  if (!rewind?.eligibleItemIds.has(itemId)) {
    return null
  }
  // Offered only while the chat can rewind now; its slot stays so the row never jumps at turn start or end.
  if (rewind.disabledReason !== null) {
    return <View style={styles.placeholder} />
  }
  const label = t('chat.messageActionsSheet.rewind', 'Rewind to here')
  return (
    <Pressable
      style={({ pressed }) => [paddedIconButton, pressed && pressedStyle]}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => openRewind(itemId)}
    >
      <Undo2 size={16} color={colors.textMuted} />
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  // Matches paddedIconButton's 32 pt layout box without its negative-margin touch bleed.
  placeholder: {
    width: spacing.xxl,
    height: spacing.xxl
  }
}))
