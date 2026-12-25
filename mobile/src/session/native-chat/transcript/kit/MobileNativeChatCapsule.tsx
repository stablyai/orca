// Something that happened and needs nothing from you: a centred pill, apart from the agent's words,
// as messaging apps mark a service message. A boundary is a MobileNativeChatDivider instead.
import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { feedback, radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'

export type MobileNativeChatCapsuleProps = {
  label: string
  /** Opens the full story, e.g. a sheet with what changed. */
  onPress?: () => void
  accessibilityLabel?: string
  fontScale: number
  testID?: string
}

export function MobileNativeChatCapsule({
  label,
  onPress,
  accessibilityLabel,
  fontScale,
  testID
}: MobileNativeChatCapsuleProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const body = (
    <Text
      numberOfLines={1}
      style={[styles.label, { fontSize: 13 * fontScale, lineHeight: 18 * fontScale }]}
    >
      {label}
    </Text>
  )
  return onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      hitSlop={{ top: 8, bottom: 8 }}
      style={({ pressed }) => [styles.pill, pressed && styles.pressed]}
      testID={testID}
    >
      {body}
    </Pressable>
  ) : (
    <View
      accessible
      accessibilityLabel={accessibilityLabel ?? label}
      style={styles.pill}
      testID={testID}
    >
      {body}
    </View>
  )
}

/** Capsules in a row of the transcript, centred and stacked when there are several. */
export function MobileNativeChatCapsules({ children }: { children: ReactNode }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return <View style={styles.stack}>{children}</View>
}

const stylesSheet = themedStyleSheet((colors) => ({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    maxWidth: '100%',
    paddingVertical: spacing.xs,
    paddingHorizontal: 11,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill
  },
  pressed: { opacity: feedback.pressedOpacity },
  label: { color: colors.textSecondary, fontWeight: '500', flexShrink: 1 },
  stack: { alignItems: 'center', gap: spacing.xsm }
}))
