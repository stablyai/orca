import { Children, Fragment, isValidElement, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import { DisclosureChevron } from './DisclosureChevron'
import { MiddleClippedText } from './MiddleClippedText'
import { LIST_ROW_PADDING } from './ListRow'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { sectionHeaderStylesSheet } from './section-header-styles'

export {
  LIST_FACE_INSET,
  LIST_FACE_SLOT,
  LIST_LEADING_INSET,
  LIST_LEADING_SLOT,
  LIST_ROW_PADDING,
  ListRow
} from './ListRow'

type ListGroupProps = {
  children: ReactNode
  separatorInset?: number
  /** Each row on its own surface, spaced apart instead of split by hairlines. */
  cards?: boolean
  style?: StyleProp<ViewStyle>
}

/** Rows on one rounded surface with hairlines between them; the group draws the separators, never the rows. */
export function ListGroup({
  children,
  separatorInset = LIST_ROW_PADDING,
  cards = false,
  style
}: ListGroupProps) {
  const styles = useThemedStyles(stylesSheet)
  const rows = Children.toArray(children).filter(isValidElement)
  if (cards) {
    return (
      <View style={[styles.cards, style]}>
        {rows.map((row) => (
          <View key={String(row.key)} style={styles.group}>
            {row}
          </View>
        ))}
      </View>
    )
  }
  return (
    <View style={[styles.group, style]}>
      {rows.map((row, index) => (
        <Fragment key={String(row.key)}>
          {index > 0 ? <View style={[styles.separator, { marginLeft: separatorInset }]} /> : null}
          {row}
        </Fragment>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  cards: { gap: spacing.sm },
  group: {
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup,
    overflow: 'hidden'
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator
  }
}))

// Kept beside ListGroup: as its own module it costs the page bundle a shared chunk under the asset ceiling.
type SectionHeaderProps = {
  title: string
  /** How many rows the section holds, drawn right after the title: "acme-web 4". */
  count?: number
  /** What a screen reader says for the header; the title by default. */
  accessibilityLabel?: string
  /** A small mark before the title, e.g. the agent a section belongs to. */
  icon?: ReactNode
  /** Right-aligned words inside the header, e.g. "Optional"; read as part of it. */
  trailing?: ReactNode
  /** A control at the header's end, e.g. a + button: its own screen-reader stop, outside the toggle. */
  action?: ReactNode
  /** Makes the header a disclosure button whose chevron turns with the state. */
  expanded?: boolean
  onToggle?: () => void
  /** Less space above, for the first section under a header. */
  first?: boolean
  /** Cut a long title in the middle, for a path whose end is the part that differs. */
  clipMiddle?: boolean
  /** Enlarged 16 pt Semibold primary heading used for Bot Items groups. */
  variant?: 'default' | 'prominent'
}

/** A section's label above a ListGroup: 13 pt by default, or 16 pt Semibold with variant="prominent". */
export function SectionHeader({
  title,
  count,
  accessibilityLabel,
  icon,
  trailing,
  action,
  expanded,
  onToggle,
  first = false,
  clipMiddle = false,
  variant = 'default'
}: SectionHeaderProps) {
  const colors = useMobileColors()
  const sectionHeaderStyles = useThemedStyles(sectionHeaderStylesSheet)
  const prominent = variant === 'prominent'
  const titleStyle = prominent
    ? [sectionHeaderStyles.title, sectionHeaderStyles.titleProminent]
    : sectionHeaderStyles.title
  const titleNode = clipMiddle ? (
    <MiddleClippedText style={titleStyle}>{title}</MiddleClippedText>
  ) : (
    <Text style={titleStyle} numberOfLines={1}>
      {title}
    </Text>
  )
  const label = (
    <>
      {icon}
      {count !== undefined ? (
        <View style={sectionHeaderStyles.titleGroup}>
          {titleNode}
          <Text style={sectionHeaderStyles.count}>{count}</Text>
        </View>
      ) : (
        titleNode
      )}
      <View style={sectionHeaderStyles.spacer} />
      {typeof trailing === 'string' ? (
        <Text style={sectionHeaderStyles.title}>{trailing}</Text>
      ) : (
        trailing
      )}
    </>
  )
  if (onToggle === undefined) {
    return (
      <View style={[sectionHeaderStyles.header, first && sectionHeaderStyles.first]}>
        <View
          style={sectionHeaderStyles.label}
          accessible={accessibilityLabel !== undefined}
          accessibilityRole={accessibilityLabel !== undefined ? 'header' : undefined}
          accessibilityLabel={accessibilityLabel}
        >
          {label}
        </View>
        {action}
      </View>
    )
  }
  // Toggle, action and chevron are siblings so a screen reader reaches the action; each fills the 44 pt band.
  const band = [
    sectionHeaderStyles.toggleBand,
    prominent && sectionHeaderStyles.toggleBandProminent,
    first && sectionHeaderStyles.first
  ]
  return (
    <View style={[sectionHeaderStyles.header, sectionHeaderStyles.toggleRow]}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? title}
        accessibilityState={{ expanded: expanded === true }}
        style={({ pressed }) => [
          sectionHeaderStyles.label,
          ...band,
          pressed && sectionHeaderStyles.pressed
        ]}
      >
        {label}
      </Pressable>
      {action ? <View style={band}>{action}</View> : null}
      <Pressable
        onPress={onToggle}
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        style={({ pressed }) => [...band, pressed && sectionHeaderStyles.pressed]}
      >
        <DisclosureChevron expanded={expanded === true} collapsedDeg={-90} expandedDeg={0}>
          <ChevronDown size={15} color={colors.textMuted} strokeWidth={2.2} />
        </DisclosureChevron>
      </Pressable>
    </View>
  )
}
