import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { Pressable, Text, type StyleProp, type ViewStyle } from 'react-native'
import { triggerMediumImpact } from '../../../platform/haptics/haptics'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../theme/themed-styles'
import { createTerminalLiveCustomKeyInput } from '../../live-input/terminal-live-accessory-input'
import { KeyReach } from './KeyReach'
import { TERMINAL_KEY_REACH, terminalDockStylesSheet } from './terminal-dock-styles'
import type { KeyRowTouch } from './use-terminal-key-row-touch'

export type MobileSessionRowCustomKeysController = Pick<
  MobileSessionGroups,
  'keyPreferences' | 'liveInput' | 'terminalSend'
>

/** The user's own keys at the end of the tablet's scrolling row; a long press offers to delete one. */
export function MobileSessionRowCustomKeys({
  controller,
  touch,
  keyStyle
}: {
  controller: MobileSessionRowCustomKeysController
  touch: KeyRowTouch
  keyStyle: (state: { pressed: boolean }) => StyleProp<ViewStyle>[]
}) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  const t = useMobileTranslation()
  const { customKeys, setDeleteKeyTarget } = controller.keyPreferences
  const { canSend } = controller.liveInput
  const { handleAccessoryKey } = controller.terminalSend
  return customKeys
    .filter((key) => key.visible !== false)
    .map((key) => (
      <Pressable
        key={key.id}
        style={({ pressed }) => [...keyStyle({ pressed }), styles.customKey]}
        disabled={!canSend}
        onPressIn={() => touch.arm(key.id)}
        onPress={(event) =>
          touch.fire(
            key.id,
            event,
            () => void handleAccessoryKey(createTerminalLiveCustomKeyInput(key))
          )
        }
        onLongPress={() => {
          triggerMediumImpact()
          setDeleteKeyTarget(key)
        }}
        delayLongPress={400}
        accessibilityRole="button"
        accessibilityLabel={t('session.accessoryKeys.sendKey', 'Send {{label}}', {
          label: key.label
        })}
        accessibilityHint={t(
          'session.terminalMoreKeys.deleteKeyHint',
          'Long press to delete this key'
        )}
      >
        <KeyReach {...TERMINAL_KEY_REACH} />
        <Text style={styles.keyText} numberOfLines={1}>
          {key.label}
        </Text>
      </Pressable>
    ))
}
