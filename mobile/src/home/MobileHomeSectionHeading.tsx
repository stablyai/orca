import type { LucideIcon } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import { SectionHeader } from '../components/list/ListGroup'
import { pressedStyle, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { homeListStylesSheet } from './home-list-styles'

// (44 - 18) / 2: the link's real touch target reaches 44 pt.
const LINK_HIT_SLOP = { top: 13, bottom: 13, left: 12, right: 12 } as const

/** A Home section's header, Settings' SectionHeader: a count after the title, and a muted note or a link at its end. */
export function MobileHomeSectionHeading(props: {
  title: string
  first: boolean
  count?: number
  aside?: string
  asideIcon?: LucideIcon
  /** Turns the aside into a link. */
  onAsidePress?: () => void
  /** A needs-you count, in its badge before the aside, and what a screen reader says for it. */
  badge?: { count: number; label: string }
  /** Makes the header a disclosure whose chevron trails it. */
  expanded?: boolean
  onToggle?: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const homeListStyles = useThemedStyles(homeListStylesSheet)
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
  const badge = props.badge?.count ? (
    <View style={homeListStyles.countBadge}>
      <Text style={homeListStyles.countBadgeText}>{props.badge.count}</Text>
    </View>
  ) : undefined
  return (
    <SectionHeader
      title={props.title}
      count={props.count}
      accessibilityLabel={[
        props.title,
        props.count,
        badge ? props.badge?.label : undefined,
        note ? props.aside : undefined
      ]
        .filter((part) => part !== undefined)
        .join(', ')}
      trailing={
        badge && note ? (
          <View style={styles.noteRow}>
            {badge}
            {note}
          </View>
        ) : (
          (badge ?? note)
        )
      }
      action={link}
      expanded={props.expanded}
      onToggle={props.onToggle}
      first={props.first}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  link: { ...type.sectionHeader, color: colors.accentBlue },
  noteRow: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  note: { ...type.footnote, flexShrink: 1, color: colors.textMuted, fontVariant: ['tabular-nums'] }
}))
