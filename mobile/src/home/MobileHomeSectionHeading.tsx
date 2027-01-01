import { ChevronRight, type LucideIcon } from 'lucide-react-native'
import type { ReactNode, Ref } from 'react'
import { Pressable, Text, View, type HostInstance } from 'react-native'
import { CountBadge } from '../components/feedback/CountBadge'
import { SectionHeader } from '../components/list/ListGroup'
import { pressedStyle, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

/** A Home section's header, Settings' SectionHeader: a count after the title, and a muted note or a link at its end. */
export function MobileHomeSectionHeading(props: {
  title: string
  first: boolean
  count?: number
  aside?: string
  asideIcon?: LucideIcon
  /** Turns the aside into a 44 pt navigation button with a trailing chevron. */
  onAsidePress?: () => void
  asideAccessibilityLabel?: string
  asideRef?: Ref<HostInstance>
  /** A button at the header's end that acts here instead of going somewhere. */
  action?: ReactNode
  headingRef?: Ref<HostInstance>
  /** On the Feed, whose padding already lines the cards up with its title: start where they start. */
  flush?: boolean
  /** A needs-you count, in its badge before the aside, and what a screen reader says for it. */
  badge?: { count: number; label: string }
  badgeInline?: boolean
  /** Makes the header a disclosure whose chevron trails it. */
  expanded?: boolean
  onToggle?: () => void
  /** The large title the Workspaces list's project headings use. */
  prominent?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const AsideIcon = props.asideIcon
  const link =
    props.aside && props.onAsidePress ? (
      <Pressable
        ref={props.asideRef}
        accessibilityRole="button"
        accessibilityLabel={props.asideAccessibilityLabel ?? props.aside}
        onPress={props.onAsidePress}
        style={({ pressed }) => [styles.actionButton, pressed && pressedStyle]}
      >
        <Text style={styles.link} numberOfLines={1}>
          {props.aside}
        </Text>
        <ChevronRight size={15} color={colors.accentBlue} strokeWidth={2.1} />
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
      titleAccessory={props.badgeInline ? badge : undefined}
      wrap={link !== undefined}
      headingRef={props.headingRef}
      accessibilityLabel={[
        props.title,
        props.count,
        badge ? props.badge?.label : undefined,
        note ? props.aside : undefined
      ]
        .filter((part) => part !== undefined)
        .join(', ')}
      trailing={
        props.badgeInline ? (
          note
        ) : badge && note ? (
          <View style={styles.noteRow}>
            {badge}
            {note}
          </View>
        ) : (
          (badge ?? note)
        )
      }
      action={
        link ?? (props.action ? <View style={styles.flatAction}>{props.action}</View> : undefined)
      }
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
  // A 32 pt button in a line of text: the rows below don't move as it comes and goes.
  flatAction: { marginVertical: -spacing.sm, marginRight: -spacing.xs },
  actionButton: {
    minHeight: 44,
    minWidth: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs
  },
  link: { ...type.sectionHeader, color: colors.accentBlue },
  noteRow: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  note: { ...type.footnote, flexShrink: 1, color: colors.textMuted, fontVariant: ['tabular-nums'] }
}))
