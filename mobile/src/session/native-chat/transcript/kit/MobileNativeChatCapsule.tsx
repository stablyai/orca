// Something that happened and needs nothing from you: a centred pill, apart from the agent's words,
// as messaging apps mark a service message. A boundary in the agent's memory gets hairlines either side.
import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { feedback, radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

export type MobileNativeChatCapsuleProps = {
  /** Left out for a plain-text pill. */
  icon?: LucideIcon
  label: string
  /** Opens the full story, e.g. a sheet with what changed. */
  onPress?: () => void
  accessibilityLabel?: string
  fontScale: number
  testID?: string
}

export function MobileNativeChatCapsule({
  icon: Icon,
  label,
  onPress,
  accessibilityLabel,
  fontScale,
  testID
}: MobileNativeChatCapsuleProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const body = (
    <>
      {Icon ? <Icon size={13 * fontScale} strokeWidth={2} color={colors.textSecondary} /> : null}
      <Text
        numberOfLines={1}
        style={[styles.label, { fontSize: 13 * fontScale, lineHeight: 18 * fontScale }]}
      >
        {label}
      </Text>
    </>
  )
  return onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      hitSlop={{ top: 8, bottom: 8 }}
      style={({ pressed }) => [styles.pill, !Icon && styles.plain, pressed && styles.pressed]}
      testID={testID}
    >
      {body}
    </Pressable>
  ) : (
    <View
      accessible
      accessibilityLabel={accessibilityLabel ?? label}
      style={[styles.pill, !Icon && styles.plain]}
      testID={testID}
    >
      {body}
    </View>
  )
}

/** Capsules in a row of the transcript, centred and stacked when there are several. */
export function MobileNativeChatCapsules({
  children,
  boundary = false
}: {
  children: ReactNode
  /** Hairlines either side: a real boundary, such as a new bot or a compacted context. */
  boundary?: boolean
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return boundary ? (
    <View style={styles.boundary}>
      <View style={styles.rule} />
      {children}
      <View style={styles.rule} />
    </View>
  ) : (
    <View style={styles.stack}>{children}</View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    maxWidth: '100%',
    paddingVertical: spacing.xs,
    paddingLeft: 9,
    paddingRight: 11,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill
  },
  plain: { paddingLeft: 11 },
  pressed: { opacity: feedback.pressedOpacity },
  label: { color: colors.textSecondary, fontWeight: '500', flexShrink: 1 },
  stack: { alignItems: 'center', gap: spacing.xsm },
  boundary: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  rule: { flex: 1, height: 0.5, backgroundColor: colors.separator }
}))
