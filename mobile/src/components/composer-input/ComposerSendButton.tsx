import { ArrowUp } from 'lucide-react-native'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useRailButtonStyle } from '../nav-bar/NavBarButton'
import { MobilePendingButton } from '../controls/MobilePendingButton'
import {
  COMPOSER_COMPACT_CONTROL_HIT_SLOP,
  COMPOSER_CONTROL_HIT_SLOP,
  composerInputStylesSheet
} from './composer-input-styles'
import { useThemedStyles } from '../../theme/themed-styles'

export function ComposerSendButton({
  onPress,
  onLongPress,
  canSend,
  sending = false,
  label = 'Send',
  size = 'default',
  onCard = false
}: {
  onPress: () => void
  /** A hold offers more ways to send; absent, a hold is a plain press. */
  onLongPress?: () => void
  canSend: boolean
  sending?: boolean
  label?: string
  /** `compact` fits a one-line box's text row. */
  size?: 'default' | 'compact'
  /** On a raised card, where the composer's own empty fill would read as a hole. */
  onCard?: boolean
}): React.JSX.Element {
  const styles = useThemedStyles(composerInputStylesSheet)
  const colors = useMobileColors()
  const compact = size === 'compact'
  const inRail = useRailButtonStyle(canSend || sending)
  return (
    <MobilePendingButton
      label={label}
      iconOnly
      icon={
        <ArrowUp
          size={inRail ? 22 : compact ? 15 : 19}
          color={canSend ? (inRail ? colors.onAccent : colors.bgBase) : colors.textMuted}
          strokeWidth={2.4}
        />
      }
      pending={sending}
      disabled={!canSend}
      onPress={onPress}
      onLongPress={onLongPress}
      style={inRail ?? [styles.sendButton, compact && styles.compactSendButton]}
      // Nothing to send is Send's own empty look, not the locked-control dim.
      disabledStyle={
        inRail ?? (onCard ? styles.sendButtonDisabledOnCard : styles.sendButtonDisabled)
      }
      spinnerColor={inRail ? colors.onAccent : colors.bgBase}
      hitSlop={compact ? COMPOSER_COMPACT_CONTROL_HIT_SLOP : COMPOSER_CONTROL_HIT_SLOP}
    />
  )
}
