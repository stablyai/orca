import { Pressable } from 'react-native'
import { Maximize2, Minimize2 } from 'lucide-react-native'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { composerInputStylesSheet as inputStylesSheet } from '../../../components/composer-input/composer-input-styles'
import { useKeyboardPersistingTaps } from '../../../platform/keyboard/keyboard-persisting-taps'
import { useThemedStyles } from '../../../theme/themed-styles'
import type { ChatWidthToggle } from './use-chat-bottom-fit'

export { ComposerUsageStrip } from '../../../composer-usage/ComposerUsageMeter'

/** Runs the chat across the iPhone Duo's status column, or keeps it clear of what the column draws. */
export function MobileNativeChatWidthToggle({
  expanded,
  onToggle
}: ChatWidthToggle): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const inputStyles = useThemedStyles(inputStylesSheet)
  // Keep focus in the composer field so the idle pill does not unmount this button mid-tap.
  const keepsFocus = useKeyboardPersistingTaps('always')
  const Icon = expanded ? Minimize2 : Maximize2
  return (
    <Pressable
      ref={keepsFocus}
      accessibilityRole="button"
      accessibilityLabel={
        expanded
          ? t('chat.composer.keepChatClear', 'Keep chat clear of the side column')
          : t('chat.composer.expandChat', 'Expand chat into the side column')
      }
      accessibilityState={{ expanded }}
      style={({ pressed }) => [inputStyles.ghostButton, pressed && inputStyles.pressed]}
      onPress={onToggle}
      hitSlop={6}
    >
      <Icon size={18} color={colors.textSecondary} strokeWidth={2} />
    </Pressable>
  )
}

/** Corner-fit chrome swaps the inset and the bar without a second style read at the call site. */
export function composerCornerStyles<
  T extends {
    composerInset: unknown
    composerInsetCornerFit: unknown
    bar: unknown
    barCornerFit: unknown
  }
>(styles: T, fitScreenCorners: boolean | undefined): T {
  if (!fitScreenCorners) {
    return styles
  }
  return { ...styles, composerInset: styles.composerInsetCornerFit, bar: styles.barCornerFit }
}

export function composerWidthGap<T>(hidden: boolean, agent: T, toggle?: ChatWidthToggle | null) {
  return { agent: hidden ? null : agent, ring: null, toggle: hidden ? null : (toggle ?? null) }
}
