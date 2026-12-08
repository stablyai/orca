import {
  Children,
  createContext,
  Fragment,
  isValidElement,
  useContext,
  type ReactNode
} from 'react'
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native'
import { ChevronDown } from '../icons/app-icons'
import { DisclosureChevron } from './DisclosureChevron'
import { listStyleMetrics as metrics } from './list-style-metrics'
import { MiddleClippedText } from './MiddleClippedText'
import { LIST_ROW_PADDING } from './ListRow'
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

const GroupedScreenContext = createContext(false)

/** Marks a screen of grouped lists (on colors.groupedBackground), whose groups take the screen's fill, not a sheet's. */
export function GroupedListScreen({ children }: { children: ReactNode }) {
  return <GroupedScreenContext.Provider value>{children}</GroupedScreenContext.Provider>
}

type ListGroupProps = {
  children: ReactNode
  separatorInset?: number
  style?: StyleProp<ViewStyle>
}

/** Rows on one rounded surface, with hairlines between them where the platform draws them; never the rows. */
export function ListGroup({ children, separatorInset = LIST_ROW_PADDING, style }: ListGroupProps) {
  const styles = useThemedStyles(stylesSheet)
  const onGroupedScreen = useContext(GroupedScreenContext)
  const rows = Children.toArray(children).filter(isValidElement)
  return (
    <View style={[styles.group, onGroupedScreen && styles.groupOnScreen, style]}>
      {rows.map((row, index) => (
        <Fragment key={String(row.key)}>
          {index > 0 && metrics.separators ? (
            <View style={[styles.separator, { marginLeft: separatorInset }]} />
          ) : null}
          {row}
        </Fragment>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  group: {
    borderRadius: metrics.groupRadius,
    backgroundColor: colors.sheetGroup,
    overflow: 'hidden'
  },
  groupOnScreen: { backgroundColor: colors.groupedSurface },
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
}

/** A section's label above a ListGroup: 13 pt in sentence case, lined up with the row text. */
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
  clipMiddle = false
}: SectionHeaderProps) {
  const colors = useMobileColors()
  const sectionHeaderStyles = useThemedStyles(sectionHeaderStylesSheet)
  const label = (
    <>
      {icon}
      {clipMiddle ? (
        <MiddleClippedText style={sectionHeaderStyles.title}>{title}</MiddleClippedText>
      ) : (
        <Text style={sectionHeaderStyles.title} numberOfLines={1}>
          {title}
        </Text>
      )}
      {count !== undefined ? <Text style={sectionHeaderStyles.count}>{count}</Text> : null}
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
  const band = [sectionHeaderStyles.toggleBand, first && sectionHeaderStyles.first]
  return (
    <View style={[sectionHeaderStyles.header, sectionHeaderStyles.toggleRow]}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? title}
        accessibilityState={{ expanded: expanded === true }}
        android_ripple={metrics.ripple ? { color: colors.translucentFill } : undefined}
        style={({ pressed }) => [
          sectionHeaderStyles.label,
          ...band,
          pressed && !metrics.ripple && sectionHeaderStyles.pressed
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
