import { triggerMediumImpact } from '../../../platform/haptics/haptics'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { Text } from '../../../ui/components/Text'
import { Pressable } from '../../../ui/primitives'
import { TERMINAL_KEY_HIT_SLOP } from './terminal-dock-styles'
import { KeyCap } from './terminal-key-cap'
import type { KeyRowTouch } from './use-terminal-key-row-touch'

/** The user's own keys at the end of the tablet's scrolling row; a long press offers to delete one. */
export function MobileSessionRowCustomKeys({
  controller,
  touch
}: {
  controller: MobileSessionController
  touch: KeyRowTouch
}) {
  const t = useMobileTranslation()
  const { customKeys, canSend, handleAccessoryKey, setDeleteKeyTarget } = controller
  return customKeys
    .filter((key) => key.visible !== false)
    .map((key) => (
      <Pressable
        key={key.id}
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
        accessibilityLabel={t('session.accessoryKeys.sendKey', 'Send {{label}}', {
          label: key.label
        })}
        accessibilityHint={t(
          'session.terminalMoreKeys.deleteKeyHint',
          'Long press to delete this key'
        )}
      >
        {({ pressed }) => (
          // The user's own keys carry an edge, told apart from the built-in ones.
          <KeyCap
            pressed={pressed}
            disabled={!canSend}
            className="h-8 min-w-9 gap-1 rounded-md border border-separator px-2"
          >
            <Text variant="mono" weight="medium" numberOfLines={1}>
              {key.label}
            </Text>
          </KeyCap>
        )}
      </Pressable>
    ))
}
