import { Keyboard, PenLine } from 'lucide-react-native'
import { Pressable, Text } from 'react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { TERMINAL_KEY_HIT_SLOP, terminalDockStylesSheet } from './terminal-dock-styles'

export function TerminalInputModeButton({
  controller: { canCompose, terminalMessageMode, toggleInputMode },
  iconOnly = false
}: {
  controller: Pick<
    MobileSessionController,
    'canCompose' | 'terminalMessageMode' | 'toggleInputMode'
  >
  iconOnly?: boolean
}) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const Icon = terminalMessageMode ? PenLine : Keyboard
  return (
    <Pressable
      style={({ pressed }) => [
        styles.modeKey,
        pressed && styles.keyPressed,
        !canCompose && styles.disabled
      ]}
      disabled={!canCompose}
      hitSlop={TERMINAL_KEY_HIT_SLOP}
      onPress={toggleInputMode}
      accessibilityRole="button"
      accessibilityLabel={
        terminalMessageMode
          ? t(
              'session.accessoryKeys.messageModeLabel',
              'Message mode: write, then send. Switch to Keys mode'
            )
          : t(
              'session.accessoryKeys.keysModeLabel',
              'Keys mode: typing goes straight to the terminal. Switch to Message mode'
            )
      }
    >
      <Icon size={15} color={colors.textPrimary} strokeWidth={2} />
      {iconOnly ? null : (
        <Text style={styles.modeKeyText}>
          {terminalMessageMode
            ? t('session.accessoryKeys.messageMode', 'Message')
            : t('session.accessoryKeys.keysMode', 'Keys')}
        </Text>
      )}
    </Pressable>
  )
}
