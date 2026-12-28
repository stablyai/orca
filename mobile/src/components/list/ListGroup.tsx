import { Children, createContext, Fragment, isValidElement, type ReactNode, type Ref } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { HostInstance, StyleProp, ViewStyle } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import { DisclosureChevron } from './DisclosureChevron'
import { MiddleClippedText } from './MiddleClippedText'
import { LIST_ROW_PADDING } from './ListRow'
import { radii } from '../../theme/mobile-theme'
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
  style?: StyleProp<ViewStyle>
}

/** True inside a group: a row that slides over something needs the group's surface of its own. */
export const InsideListGroupContext = createContext(false)

/** Rows on one rounded surface with hairlines between them; the group draws the separators, never the rows. */
export function ListGroup({ children, separatorInset = LIST_ROW_PADDING, style }: ListGroupProps) {
  const styles = useThemedStyles(stylesSheet)
  const rows = Children.toArray(children).filter(isValidElement)
  return (
    <View style={[styles.group, style]}>
      <InsideListGroupContext value>
        {rows.map((row, index) => (
          <Fragment key={String(row.key)}>
            {index > 0 ? <View style={[styles.separator, { marginLeft: separatorInset }]} /> : null}
            {row}
          </Fragment>
        ))}
      </InsideListGroupContext>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  group: {
    borderRadius: radii.group,
    backgroundColor: colors.sheetGroup,
    overflow: 'hidden'
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    marginRight: LIST_ROW_PADDING,
    backgroundColor: colors.separator
  }
}))

const FIRST_BAND_HIT_SLOP = { top: 6, bottom: 6 } as const

// Kept beside ListGroup: as its own module it costs the page bundle a shared chunk under the asset ceiling.
type SectionHeaderProps = {
  title: string
  /** How many rows the section holds, drawn right after the title: "acme-web 4". */
  count?: number
  /** Inline after the title and optional count. */
  titleAccessory?: ReactNode
  /** Keep the disclosure row height while the toggle is absent. */
  disclosureBand?: boolean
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
  wrap?: boolean
  headingRef?: Ref<HostInstance>
}

/** A section's label above a ListGroup: 13 pt by default, or 16 pt Semibold with variant="prominent". */
export function SectionHeader({
  title,
  count,
  titleAccessory,
  disclosureBand,
  accessibilityLabel,
  icon,
  trailing,
  action,
  expanded,
  onToggle,
  first = false,
  clipMiddle = false,
  variant = 'default',
  wrap = false,
  headingRef
}: SectionHeaderProps) {
  const colors = useMobileColors()
  const s = useThemedStyles(sectionHeaderStylesSheet)
  const prominent = variant === 'prominent'
  const titleStyle = prominent ? s.lg : s.title
  const label = (
    <>
      {icon}
      <View style={[s.pair, wrap && s.pairInline]}>
        {clipMiddle ? (
          <MiddleClippedText style={titleStyle}>{title}</MiddleClippedText>
        ) : (
          <Text style={titleStyle} numberOfLines={1}>
            {title}
          </Text>
        )}
        {count !== undefined ? <Text style={s.count}>{count}</Text> : null}
        {titleAccessory}
      </View>
      {typeof trailing === 'string' ? <Text style={s.title}>{trailing}</Text> : trailing}
    </>
  )
  if (onToggle === undefined) {
    const labeled = accessibilityLabel !== undefined
    return (
      <View
        style={[
          s.header,
          wrap && s.headerWrap,
          disclosureBand && s.band,
          first && (wrap ? s.headerWrapFirst : s.first)
        ]}
      >
        <View
          ref={headingRef}
          tabIndex={headingRef ? -1 : undefined}
          style={[s.label, wrap && s.labelWrap]}
          accessible={labeled}
          accessibilityRole={labeled ? 'header' : undefined}
          accessibilityLabel={accessibilityLabel}
        >
          {label}
        </View>
        {action}
      </View>
    )
  }
  const open = expanded === true
  // For `first`, drop minHeight centering so the title aligns 0px with non-toggle first headings; hitSlop preserves 44pt touch area.
  const band = [s.band, prominent && s.lgBand, first && s.firstBand]
  const bandHitSlop = first ? FIRST_BAND_HIT_SLOP : undefined
  return (
    <View style={[s.header, s.row]}>
      <Pressable
        onPress={onToggle}
        hitSlop={bandHitSlop}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? title}
        accessibilityState={{ expanded: open }}
        style={({ pressed }) => [s.label, ...band, pressed && s.pressed]}
      >
        {label}
      </Pressable>
      {action ? <View style={band}>{action}</View> : null}
      <Pressable
        onPress={onToggle}
        hitSlop={bandHitSlop}
        accessible={false}
        tabIndex={-1}
        importantForAccessibility="no-hide-descendants"
        style={({ pressed }) => [...band, pressed && s.pressed]}
      >
        <DisclosureChevron expanded={open} collapsedDeg={-90} expandedDeg={0}>
          <ChevronDown size={15} color={colors.textMuted} strokeWidth={2.2} />
        </DisclosureChevron>
      </Pressable>
    </View>
  )
}
