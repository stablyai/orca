import { Pressable, Text } from 'react-native'
import { triggerMediumImpact } from '../../../platform/haptics/haptics'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { TERMINAL_KEY_HIT_SLOP, terminalDockStylesSheet } from './terminal-dock-styles'
import type { useTerminalKeyRowTouch } from './use-terminal-key-row-touch'

/** The user's own keys from Settings on the key row: a tap sends, a long press offers delete. */
export function MobileSessionCustomKeys({
  controller,
  touch,
  sendKeyLabel
}: {
  controller: MobileSessionController
  touch: ReturnType<typeof useTerminalKeyRowTouch>
  sendKeyLabel: (label: string) => string
}) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  const t = useMobileTranslation()
  const { customKeys, canSend, handleAccessoryKey, setDeleteKeyTarget } = controller
  return customKeys
    .filter((key) => key.visible !== false)
    .map((key) => (
      <Pressable
        key={key.id}
        style={({ pressed }) => [
          styles.key,
          pressed && styles.keyPressed,
          !canSend && styles.disabled,
          styles.customKey
        ]}
        disabled={!canSend}
        hitSlop={TERMINAL_KEY_HIT_SLOP}
        onPressIn={() => touch.arm(key.id)}
        onPress={(event) =>
          touch.fire(key.id, event, () => void handleAccessoryKey({ bytes: key.bytes }))
        }
        onLongPress={() => {
          triggerMediumImpact()
          setDeleteKeyTarget(key)
        }}
        delayLongPress={400}
        accessibilityRole="button"
        accessibilityLabel={sendKeyLabel(key.label)}
        accessibilityHint={t(
          'session.terminalMoreKeys.deleteKeyHint',
          'Long press to delete this key'
        )}
      >
        <Text style={styles.keyText} numberOfLines={1}>
          {key.label}
        </Text>
      </Pressable>
    ))
}
