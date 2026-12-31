import { Text } from 'react-native'
import type { AgentSmartKey, AgentSmartKeySet } from '#shared/terminal/input/agent-smart-keys'
import { useThemedStyles } from '../../../theme/themed-styles'
import { MobileSessionSmartKeys } from './MobileSessionSmartKeys'
import { RAIL_KEY_REACH, terminalRailStylesSheet } from './terminal-rail-styles'
import { TOOLBAR_KEY_REACH, terminalToolbarStylesSheet } from './terminal-toolbar-styles'
import type { KeyRowTouch } from './use-terminal-key-row-touch'

/** The longest word the strip fits at the size of its other keys. */
const RAIL_LABEL_CHARS = 5

/** A key's word. `rail` is for the iPhone Duo's side strip, on each of these. */
export function ToolbarLabel(props: { text: string; armed: boolean; rail: boolean }) {
  const styles = useThemedStyles(terminalToolbarStylesSheet)
  const railStyles = useThemedStyles(terminalRailStylesSheet)
  const { text, armed, rail } = props
  return (
    <Text
      style={[
        rail ? railStyles.itemText : styles.itemText,
        rail && text.length > RAIL_LABEL_CHARS && railStyles.itemTextLong,
        armed && styles.itemTextArmed
      ]}
      numberOfLines={1}
    >
      {text}
    </Text>
  )
}

/** The name the user gave a key of their own. */
export function ToolbarCustomLabel({ text, rail }: { text: string; rail: boolean }) {
  const styles = useThemedStyles(terminalToolbarStylesSheet)
  const railStyles = useThemedStyles(terminalRailStylesSheet)
  return (
    <Text
      style={[styles.itemText, rail ? railStyles.customText : styles.customItemText]}
      numberOfLines={rail ? 2 : 1}
    >
      {text}
    </Text>
  )
}

/** The running agent's keys, drawn like the toolbar's other items. */
export function ToolbarAgentKeys({
  keySet,
  disabled,
  rail,
  touch,
  onPress
}: {
  keySet: AgentSmartKeySet
  disabled: boolean
  rail: boolean
  touch: KeyRowTouch
  onPress: (key: AgentSmartKey) => void
}) {
  const styles = useThemedStyles(terminalToolbarStylesSheet)
  const railStyles = useThemedStyles(terminalRailStylesSheet)
  return (
    <MobileSessionSmartKeys
      keySet={keySet}
      disabled={disabled}
      groupStyle={[styles.smartGroup, rail && railStyles.smartGroup]}
      keyStyle={[styles.smartKey, rail && railStyles.smartKey]}
      wordStyle={rail && railStyles.smartWord}
      reach={rail ? RAIL_KEY_REACH : TOOLBAR_KEY_REACH}
      onPressIn={(key) => touch.arm(`smart:${key.id}`)}
      onPress={(key, event) => touch.fire(`smart:${key.id}`, event, () => onPress(key))}
    />
  )
}
