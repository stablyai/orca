import type { ComponentType, ReactNode } from 'react'
import { StyleSheet, type GestureResponderEvent, type PressableProps } from 'react-native'

type KeyProps = Pick<
  PressableProps,
  'disabled' | 'hitSlop' | 'onPressIn' | 'onPress' | 'accessibilityRole' | 'accessibilityLabel'
> & { children: (state: { pressed: boolean }) => ReactNode }
import type {
  AgentSmartKey,
  AgentSmartKeyName,
  AgentSmartKeySet
} from '../../../../../src/shared/terminal/input/agent-smart-keys'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { Text } from '../../../ui/components/Text'
import { Pressable, View } from '../../../ui/primitives'
import { TERMINAL_KEY_HIT_SLOP } from './terminal-dock-styles'
import { KeyCap } from './terminal-key-cap'

export function smartKeyWord(t: Translate, name: AgentSmartKeyName): string {
  switch (name) {
    case 'stop':
      return t('session.smartKeys.stop', 'Stop')
    case 'sendNow':
      return t('session.smartKeys.sendNow', 'Send now')
    case 'background':
      return t('session.smartKeys.background', 'Background')
    case 'mode':
      return t('session.smartKeys.mode', 'Mode')
    case 'yes':
      return t('session.smartKeys.yes', 'Yes')
    case 'always':
      return t('session.smartKeys.always', 'Always')
    case 'no':
      return t('session.smartKeys.no', 'No')
    case 'cancel':
      return t('session.smartKeys.cancel', 'Cancel')
    case 'history':
      return t('session.smartKeys.history', 'History')
    case 'rewind':
      return t('session.smartKeys.rewind', 'Rewind')
    case 'queue':
      return t('session.smartKeys.queue', 'Queue')
    case 'edit':
      return t('session.smartKeys.edit', 'Edit')
    case 'answer':
      return t('session.smartKeys.answer', 'Answer')
    case 'skip':
      return t('session.smartKeys.skip', 'Skip')
    case 'confirm':
      return t('session.smartKeys.confirm', 'Confirm')
    case 'reject':
      return t('session.smartKeys.reject', 'Reject')
  }
}

/**
 * The agent's keys for its current state: in a capsule at the front of the key row (`row`), bare in
 * the toolbar pill (`toolbar`), or at the top of the phone dock's open keys, wrapping (`dock`).
 */
export type SmartKeysVariant = 'row' | 'toolbar' | 'dock'

const GROUP_CLASS: Record<SmartKeysVariant, string> = {
  // Paper's concentric step: a 16 capsule 6 around the 10-cornered keys.
  row: 'h-11 flex-row items-center gap-1 rounded-lg border border-separator bg-card pr-1.5 pl-2',
  toolbar: 'h-11 flex-row items-center gap-0.5',
  dock: 'flex-row flex-wrap items-center gap-1 self-start'
}

const KEY_CLASS: Record<SmartKeysVariant, string> = {
  row: 'h-8 min-w-9 gap-1 rounded-md px-2',
  toolbar: 'h-11 min-w-11 rounded-full px-2',
  dock: 'h-8 min-w-9 gap-1 rounded-md px-2'
}

export function MobileSessionSmartKeys({
  keySet,
  disabled,
  onPressIn,
  onPress,
  variant = 'row',
  KeyComponent = Pressable
}: {
  keySet: AgentSmartKeySet
  disabled: boolean
  onPressIn: (key: AgentSmartKey) => void
  onPress: (key: AgentSmartKey, event: GestureResponderEvent) => void
  variant?: SmartKeysVariant
  /** The phone dock's key, which draws its own focus ring. */
  KeyComponent?: ComponentType<KeyProps>
}) {
  const t = useMobileTranslation()
  return (
    <>
      <View className={GROUP_CLASS[variant]}>
        <MobileAgentIcon agentId={keySet.agentId} size={16} />
        {keySet.keys.map((key) => {
          const word = key.name ? smartKeyWord(t, key.name) : null
          const tone = key.primary ? 'onPrimary' : 'foreground'
          return (
            <KeyComponent
              key={key.id}
              disabled={disabled}
              hitSlop={variant === 'row' ? TERMINAL_KEY_HIT_SLOP : undefined}
              onPressIn={() => onPressIn(key)}
              onPress={(event) => onPress(key, event)}
              accessibilityRole="button"
              accessibilityLabel={
                word
                  ? t('session.smartKeys.keyLabel', '{{word}}, sends {{combo}}', {
                      word,
                      combo: key.combo
                    })
                  : t('session.accessoryKeys.sendKey', 'Send {{label}}', { label: key.combo })
              }
            >
              {({ pressed }) => (
                <KeyCap
                  pressed={pressed}
                  tone={key.primary ? 'primary' : 'fill'}
                  disabled={disabled}
                  className={KEY_CLASS[variant]}
                >
                  {word ? (
                    <View className="items-center">
                      <Text variant="caption" weight="semibold" tone={tone}>
                        {word}
                      </Text>
                      <Text
                        variant="caption"
                        tone={key.primary ? 'onPrimary' : 'muted'}
                        className="font-mono"
                      >
                        {key.combo}
                      </Text>
                    </View>
                  ) : (
                    <Text variant="mono" weight="medium" tone={tone}>
                      {key.combo}
                    </Text>
                  )}
                </KeyCap>
              )}
            </KeyComponent>
          )
        })}
      </View>
      {variant === 'row' ? (
        <View className="h-6 bg-separator" style={{ width: StyleSheet.hairlineWidth }} />
      ) : null}
    </>
  )
}
