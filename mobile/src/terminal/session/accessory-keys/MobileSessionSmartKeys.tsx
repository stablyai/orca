import type { ComponentType } from 'react'
import {
  Pressable,
  Text,
  View,
  type GestureResponderEvent,
  type PressableProps,
  type StyleProp,
  type TextStyle,
  type ViewStyle
} from 'react-native'
import type {
  AgentSmartKey,
  AgentSmartKeyName,
  AgentSmartKeySet
} from '#shared/terminal/input/agent-smart-keys'
import { ReadFirst } from '../../../components/bottom-drawer/ReadFirst'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { MOVES_ON } from '../../../platform/repeat-tap'
import { KeyReach, type KeyReachInsets } from './KeyReach'
import { TERMINAL_KEY_REACH, terminalDockStylesSheet } from './terminal-dock-styles'
import { useThemedStyles } from '../../../theme/themed-styles'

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
 * The agent's keys for its current state, in a capsule at the front of the key row, or at the top
 * of the phone dock's open keys, where they're full size and wrap (`keyStyle`, `groupStyle`).
 */
export function MobileSessionSmartKeys({
  keySet,
  disabled,
  onPressIn,
  onPress,
  keyStyle,
  groupStyle,
  wordStyle,
  reach = keyStyle ? undefined : TERMINAL_KEY_REACH,
  KeyComponent = Pressable
}: {
  keySet: AgentSmartKeySet
  disabled: boolean
  onPressIn: (key: AgentSmartKey) => void
  onPress: (key: AgentSmartKey, event: GestureResponderEvent) => void
  keyStyle?: StyleProp<ViewStyle>
  groupStyle?: StyleProp<ViewStyle>
  wordStyle?: StyleProp<TextStyle>
  reach?: KeyReachInsets
  KeyComponent?: ComponentType<PressableProps>
}) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  const t = useMobileTranslation()
  const asks = keySet.state === 'permission' || keySet.state === 'question'
  const Group = asks ? ReadFirst : View
  return (
    <>
      <Group style={[styles.smartGroup, groupStyle]}>
        <MobileAgentIcon agentId={keySet.agentId} size={13} />
        {keySet.keys.map((key) => {
          const word = key.name ? smartKeyWord(t, key.name) : null
          return (
            <KeyComponent
              key={key.id}
              style={({ pressed }) => [
                styles.key,
                keyStyle,
                key.primary && styles.smartKeyPrimary,
                pressed && styles.keyPressed,
                disabled && styles.disabled
              ]}
              disabled={disabled}
              // A number answers one of several questions, then stays for the next.
              {...(keySet.state === 'question' && key.id.startsWith('option') && MOVES_ON)}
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
              {reach ? <KeyReach {...reach} /> : null}
              {word ? (
                <View style={styles.smartKeyStack}>
                  <Text
                    style={[
                      styles.smartKeyWord,
                      wordStyle,
                      key.primary && styles.smartKeyPrimaryText
                    ]}
                  >
                    {word}
                  </Text>
                  <Text style={[styles.smartKeyCombo, key.primary && styles.smartKeyPrimaryText]}>
                    {key.combo}
                  </Text>
                </View>
              ) : (
                <Text style={styles.keyText}>{key.combo}</Text>
              )}
            </KeyComponent>
          )
        })}
      </Group>
      {groupStyle ? null : <View style={styles.smartDivider} />}
    </>
  )
}
