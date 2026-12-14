import { Pressable, StyleSheet } from 'react-native'
import { Ellipsis } from 'lucide-react-native'
import { spacing } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

/** The "…" at the end of a bot's name: its settings, without opening its chat first. */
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
      <Ellipsis size={16} color={colors.textMuted} />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  // A full touch target that reaches over the row's end padding and past the title line, so the mark
  // sits at the row's top right, clear of the age below, and takes little of the name's width.
  button: {
    width: 44,
    height: 44,
    marginVertical: -12,
    marginLeft: -spacing.xs,
    marginRight: -spacing.lg,
    paddingRight: spacing.lg,
    // The dots start level with the top of the count badge, a little above the name's letters.
    paddingTop: 6,
    alignItems: 'flex-end'
  }
})
