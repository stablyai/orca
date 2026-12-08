import { Children, Fragment, isValidElement, use, type ReactNode } from 'react'
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import { InsideBottomDrawerContext } from '../bottom-drawer/bottom-drawer-modal-host-scope'
import { DisclosureChevron } from './DisclosureChevron'
import { MiddleClippedText } from './MiddleClippedText'
import { LIST_ROW_PADDING, TABULAR_NUMS } from './ListRow'
import { pressFeedbackStyle, usePressedState } from '../controls/press-feedback'
import { cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { ICON_STROKE } from '../../ui/icon'
import { useUiColors } from '../../ui/theme/use-ui-colors'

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

/** Rows on one card (Paper ListSection, inset grouped): radius lg, hairlines inset to the text start.
 *  In a sheet the rows sit straight on its popover surface, as Paper's Sheet board draws its lists. */
export function ListGroup({ children, separatorInset = LIST_ROW_PADDING, style }: ListGroupProps) {
  const onSheet = use(InsideBottomDrawerContext)
  const rows = Children.toArray(children).filter(isValidElement)
  return (
    <View className={cn('overflow-hidden rounded-lg', !onSheet && 'bg-card')} style={style}>
      {rows.map((row, index) => (
        <Fragment key={String(row.key)}>
          {index > 0 ? (
            <View
              className="bg-separator"
              style={{ marginLeft: separatorInset, height: StyleSheet.hairlineWidth }}
            />
          ) : null}
          {row}
        </Fragment>
      ))}
    </View>
  )
}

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

/** A section's label above a ListGroup (Paper ListSection header): footnote muted, 24 above, 8 below. */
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
  const colors = useUiColors()
  const labelPress = usePressedState()
  const chevronPress = usePressedState()
  const label = (
    <>
      {icon}
      {clipMiddle ? (
        <MiddleClippedText className="text-footnote text-muted-foreground">
          {title}
        </MiddleClippedText>
      ) : (
        <Text variant="footnote" tone="muted" numberOfLines={1} className="shrink">
          {title}
        </Text>
      )}
      {count !== undefined ? (
        <Text variant="footnote" tone="muted" style={TABULAR_NUMS}>
          {count}
        </Text>
      ) : null}
      <View className="flex-1" />
      {typeof trailing === 'string' ? (
        <Text variant="footnote" tone="muted" className="shrink">
          {trailing}
        </Text>
      ) : (
        trailing
      )}
    </>
  )
  if (onToggle === undefined) {
    return (
      <View className={cn('flex-row items-center gap-1 px-4 pb-2', first ? 'pt-2' : 'pt-6')}>
        <View
          className="min-w-0 flex-1 flex-row items-center gap-1"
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
  const band = cn('min-h-11 justify-center pb-2', first ? 'pt-2' : 'pt-6')
  return (
    <View className="flex-row items-stretch gap-1 px-4">
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? title}
        accessibilityState={{ expanded: expanded === true }}
        className={cn('min-w-0 flex-1', band)}
        onPressIn={labelPress.onPressIn}
        onPressOut={labelPress.onPressOut}
      >
        <MotionSurface
          className="flex-row items-center gap-1"
          style={pressFeedbackStyle('button', labelPress.pressed, { reduceMotion: false })}
        >
          {label}
        </MotionSurface>
      </Pressable>
      {action ? <View className={band}>{action}</View> : null}
      <Pressable
        onPress={onToggle}
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        className={band}
        onPressIn={chevronPress.onPressIn}
        onPressOut={chevronPress.onPressOut}
      >
        <MotionSurface
          style={pressFeedbackStyle('button', chevronPress.pressed, { reduceMotion: false })}
        >
          <DisclosureChevron expanded={expanded === true} collapsedDeg={-90} expandedDeg={0}>
            <ChevronDown size={16} color={colors.mutedForeground} strokeWidth={ICON_STROKE} />
          </DisclosureChevron>
        </MotionSurface>
      </Pressable>
    </View>
  )
}
