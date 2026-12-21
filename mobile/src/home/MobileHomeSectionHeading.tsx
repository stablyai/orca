import type { LucideIcon } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import { CountBadge } from '../components/feedback/CountBadge'
import { SectionHeader } from '../components/list/ListGroup'
import { pressedStyle, radii, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

// (44 - 30) / 2: the icon button's touch target reaches 44 pt.
const ICON_HIT_SLOP = { top: 7, bottom: 7, left: 7, right: 7 } as const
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
  /** On the Feed, whose padding already lines the cards up with its title: start where they start. */
  flush?: boolean
  /** A needs-you count, in its badge before the aside, and what a screen reader says for it. */
  badge?: { count: number; label: string }
  /** Makes the header a disclosure whose chevron trails it. */
  expanded?: boolean
  onToggle?: () => void
  /** The large title the Workspaces list's project headings use. */
  prominent?: boolean
  /** A round icon button at the heading's end, e.g. Computers' + that pairs one. */
  iconAction?: { icon: LucideIcon; label: string; onPress: () => void }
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
  const IconAction = props.iconAction?.icon
  const iconButton =
    props.iconAction && IconAction ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.iconAction.label}
        hitSlop={ICON_HIT_SLOP}
        onPress={props.iconAction.onPress}
        style={({ pressed }) => [styles.iconButton, pressed && pressedStyle]}
      >
        <IconAction size={17} color={colors.textPrimary} strokeWidth={2.2} />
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
  const badge = props.badge?.count ? <CountBadge count={props.badge.count} /> : undefined
  const header = (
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
      action={link ?? iconButton}
      expanded={props.expanded}
      onToggle={props.onToggle}
      first={props.first}
      variant={props.prominent ? 'prominent' : 'default'}
    />
  )
  // The header insets 16 pt for rows inside a card; on the Feed the card already starts there.
  return props.flush ? <View style={styles.flush}>{header}</View> : header
}

const stylesSheet = themedStyleSheet((colors) => ({
  flush: { marginHorizontal: -spacing.lg },
  iconButton: {
    width: 30,
    height: 30,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  link: { ...type.sectionHeader, color: colors.accentBlue },
  noteRow: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  note: { ...type.footnote, flexShrink: 1, color: colors.textMuted, fontVariant: ['tabular-nums'] }
}))
