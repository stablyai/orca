import { ArrowUp } from 'lucide-react-native'
import { ICON_STROKE } from '../../ui/icon'
import { useUiColors } from '../../ui/theme/use-ui-colors'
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
  size = 'default'
}: {
  onPress: () => void
  /** A hold offers more ways to send; absent, a hold is a plain press. */
  onLongPress?: () => void
  canSend: boolean
  sending?: boolean
  label?: string
  /** `compact` fits a one-line box's text row. */
  size?: 'default' | 'compact'
}): React.JSX.Element {
  const styles = useThemedStyles(composerInputStylesSheet)
  const colors = useUiColors()
  const compact = size === 'compact'
  return (
    <MobilePendingButton
      label={label}
      iconOnly
      icon={
        // Paper IconButton filled: a 24 glyph (20 in the compact 32 control), faint while there's nothing to send.
        <ArrowUp
          size={compact ? 20 : 24}
          color={canSend ? colors.primaryForeground : colors.faintForeground}
          strokeWidth={ICON_STROKE}
        />
      }
      pending={sending}
      disabled={!canSend}
      onPress={onPress}
      onLongPress={onLongPress}
      style={[styles.sendButton, compact && styles.compactSendButton]}
      // Nothing to send is Send's own empty look, not the locked-control dim.
      disabledStyle={styles.sendButtonDisabled}
      spinnerColor={colors.primaryForeground}
      hitSlop={compact ? COMPOSER_COMPACT_CONTROL_HIT_SLOP : COMPOSER_CONTROL_HIT_SLOP}
    />
  )
}
