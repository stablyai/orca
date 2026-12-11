import { useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { borderWidth, hitTarget, screenMargin, space } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { Button } from './Button'
import { IconButton, type IconButtonProps } from './IconButton'
import { Text } from './Text'

export type BarAction = Pick<IconButtonProps, 'icon' | 'label' | 'onPress'>

// Equal side slots keep the title centred; two 44 symbols each unless the trailing side has more.
const MIN_SLOT_ACTIONS = 2
const ICON_ROW_INSET = space[1]
const NO_ACTIONS: readonly BarAction[] = []

const sheet = uiStyleSheet(({ colors }) => ({
  hairlineBelow: { borderBottomWidth: borderWidth.hairline, borderBottomColor: 'transparent' },
  scrolled: { borderBottomColor: colors.separator },
  // minHeight so Dynamic Type can grow the title instead of clipping it.
  row: {
    minHeight: hitTarget,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: ICON_ROW_INSET
  },
  slot: { flexDirection: 'row', flexShrink: 0 },
  slotEnd: { justifyContent: 'flex-end' },
  title: { flex: 1, minWidth: 0, textAlign: 'center' },
  spacer: { flex: 1 },
  largeTitle: { paddingBottom: space[2] },
  toolbar: {
    borderTopWidth: borderWidth.hairline,
    borderTopColor: colors.separator,
    paddingTop: space[2],
    paddingLeft: ICON_ROW_INSET,
    flexDirection: 'row',
    alignItems: 'center'
  },
  // Lets a long label truncate inside the button instead of pushing it off the row.
  primary: { flexShrink: 1, minWidth: 0 }
}))

function ActionSlot({
  actions,
  width,
  end = false
}: {
  actions: readonly BarAction[]
  width: number
  end?: boolean
}): React.JSX.Element {
  const styles = useUiStyles(sheet)
  return (
    <View style={[styles.slot, end ? styles.slotEnd : null, { width }]}>
      {actions.map((action) => (
        <IconButton key={action.label} {...action} />
      ))}
    </View>
  )
}

export type TopBarProps = {
  title: string
  // At most two symbols plus ⋯ (More) last.
  trailing?: readonly BarAction[]
  // The content under the bar has scrolled: shows the hairline, and the title on a large bar.
  scrolled?: boolean
} & (
  | { variant: 'inline'; leading?: BarAction } // Pushed pages: back plus a short title.
  | { variant: 'large'; leading?: undefined } // Top-level lists: LargeTitle heads the content.
)

/** A screen's top bar, under the status bar. */
export function TopBar({
  title,
  variant,
  leading,
  trailing = NO_ACTIONS,
  scrolled = false
}: TopBarProps): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const insets = useSafeAreaInsets()
  const slotWidth = Math.max(MIN_SLOT_ACTIONS, trailing.length) * hitTarget
  // On a large bar the title waits until LargeTitle has scrolled under it.
  const showTitle = variant === 'inline' || scrolled
  return (
    <View
      style={[styles.hairlineBelow, scrolled ? styles.scrolled : null, { paddingTop: insets.top }]}
    >
      <View style={styles.row}>
        <ActionSlot actions={leading ? [leading] : NO_ACTIONS} width={slotWidth} />
        {showTitle ? (
          <Text variant="headline" role="heading" numberOfLines={1} style={styles.title}>
            {title}
          </Text>
        ) : (
          <View style={styles.spacer} />
        )}
        <ActionSlot actions={trailing} width={slotWidth} end />
      </View>
    </View>
  )
}

/** The 28/34 title of a large TopBar: the first item in the scroll content, so it scrolls away. */
export function LargeTitle({ title }: { title: string }): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const { width } = useWindowDimensions()
  return (
    <View style={[styles.largeTitle, { paddingHorizontal: screenMargin(width) }]}>
      <Text variant="display" role="heading" numberOfLines={1}>
        {title}
      </Text>
    </View>
  )
}

export type ToolbarProps = {
  // Symbols leading.
  actions?: readonly BarAction[]
  // The page's one prominent action, trailing in thumb reach.
  primary: { label: string; onPress: () => void }
}

/** Bottom toolbar on detail pages, above the home indicator. Never with the tab bar on Android. */
export function Toolbar({ actions = NO_ACTIONS, primary }: ToolbarProps): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const insets = useSafeAreaInsets()
  const { width } = useWindowDimensions()
  return (
    <View
      style={[
        styles.toolbar,
        {
          paddingRight: screenMargin(width),
          // Without a home indicator, keep the 8 above the row below it too.
          paddingBottom: Math.max(insets.bottom, space[2])
        }
      ]}
    >
      {actions.map((action) => (
        <IconButton key={action.label} {...action} />
      ))}
      <View style={styles.spacer} />
      <View style={styles.primary}>
        <Button variant="primary" label={primary.label} onPress={primary.onPress} />
      </View>
    </View>
  )
}
