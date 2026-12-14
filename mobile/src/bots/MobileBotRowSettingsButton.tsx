import { Pressable, StyleSheet } from 'react-native'
import { Settings } from 'lucide-react-native'
import { spacing } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

/** The gear at the end of a bot's row: its settings, without opening its chat first. */
export function MobileBotRowSettingsButton(props: { label: string; onPress: () => void }) {
  const colors = useMobileColors()
  return (
    <Pressable
      onPress={(event) => {
        // The row under it opens the chat.
        event.stopPropagation()
        props.onPress()
      }}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      style={styles.button}
    >
      <Settings size={16} color={colors.textMuted} />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  // A full touch target that reaches into the row's end padding, so the text loses less width.
  button: {
    width: 44,
    height: 44,
    marginLeft: -spacing.sm,
    marginRight: -spacing.md,
    alignItems: 'center',
    justifyContent: 'center'
  }
})
