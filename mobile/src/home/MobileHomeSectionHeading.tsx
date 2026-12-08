import type { AppIcon } from '../components/icons/app-icons'
import { Pressable, Text, View } from 'react-native'
import { SectionHeader } from '../components/list/ListGroup'
import { pressedStyle, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

// (44 - 18) / 2: the link's real touch target reaches 44 pt.
const LINK_HIT_SLOP = { top: 13, bottom: 13, left: 12, right: 12 } as const

/** A Home section's header, Settings' SectionHeader: a count after the title, and a muted note or a link at its end. */
export function MobileHomeSectionHeading(props: {
  title: string
  first: boolean
  count?: number
  aside?: string
  asideIcon?: AppIcon
  /** Turns the aside into a link. */
  onAsidePress?: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const AsideIcon = props.asideIcon
  const link =
    props.aside && props.onAsidePress ? (
      <Pressable
        accessibilityRole="link"
        hitSlop={LINK_HIT_SLOP}
        onPress={props.onAsidePress}
        style={({ pressed }) => pressed && pressedStyle}
      >
        <Text style={styles.link}>{props.aside}</Text>
      </Pressable>
    ) : undefined
  const note =
    props.aside && !props.onAsidePress ? (
      <View style={styles.noteRow}>
        {AsideIcon ? <AsideIcon size={13} color={colors.textMuted} /> : null}
        <Text style={styles.note} numberOfLines={1}>
          {props.aside}
        </Text>
      </View>
    ) : undefined
  return (
    <SectionHeader
      title={props.title}
      count={props.count}
      accessibilityLabel={[props.title, props.count, note ? props.aside : undefined]
        .filter((part) => part !== undefined)
        .join(', ')}
      trailing={note}
      action={link}
      first={props.first}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  link: { ...type.sectionHeader, color: colors.accentBlue },
  noteRow: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  note: { ...type.footnote, flexShrink: 1, color: colors.textMuted, fontVariant: ['tabular-nums'] }
}))
