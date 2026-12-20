import { ChevronRight } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** A small grey heading on the page; tapping folds it, and only a folded one shows a chevron. */
export function SimpleSectionHeading(props: {
  title: string
  collapsed: boolean
  indent?: number
  onToggle?: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const content = (
    <>
      <Text style={styles.title} numberOfLines={1}>
        {props.title}
      </Text>
      {props.collapsed ? <ChevronRight size={13} color={colors.textMuted} /> : null}
    </>
  )
  const padding = props.indent ? { paddingLeft: spacing.lg + props.indent } : undefined
  if (!props.onToggle) {
    return (
      <View style={[styles.heading, padding]} accessibilityRole="header">
        {content}
      </View>
    )
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.title}
      accessibilityState={{ expanded: !props.collapsed }}
      onPress={props.onToggle}
      style={({ pressed }) => [styles.heading, padding, pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  )
}

/** The quiet "3 more" line that ends a section with older rows folded away. */
export function SimpleMoreLine(props: { label: string; onPress: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      style={({ pressed }) => [styles.more, pressed && styles.pressed]}
    >
      <Text style={styles.moreText}>{props.label}</Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingTop: spacing.lgx,
    paddingBottom: spacing.xs,
    paddingHorizontal: spacing.lg
  },
  title: { ...type.meta, flexShrink: 1, fontWeight: '500', color: colors.textMuted },
  pressed: { opacity: 0.6 },
  more: { paddingVertical: 11, paddingLeft: 52, paddingRight: spacing.lg },
  moreText: { ...type.rowSubtitle, color: colors.textMuted }
}))
