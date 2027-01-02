import {
  Children,
  Fragment,
  createContext,
  isValidElement,
  useContext,
  type ComponentType,
  type ReactNode,
  type Ref
} from 'react'
import {
  Pressable,
  StyleSheet,
  View,
  type HostInstance,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { ChevronLeft } from 'lucide-react-native'
import { MOVES_ON } from '../../platform/repeat-tap'
import { SwapFace } from '../motion/ControlSwap'
import { feedback, radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useSideRailButton } from '../../layout/side-rail-button-size'

export const NAV_BAR_BUTTON_SIZE = 36
/** The icon grid: a 22 pt box with a 2 pt line, as the tab count's square. */
export const NAV_BAR_ICON_SIZE = 22
const ICON_STROKE = 2
/** Lucide's chevron fills half its box, so this size draws it 9 x 16 pt. */
const BACK_ICON_SIZE = 28
const LUCIDE_BOX = 24
/** The pad around the button that makes a 44 pt target; pages ignore hitSlop. Negative margins keep the 36 pt layout. */
const TARGET_PAD = (44 - NAV_BAR_BUTTON_SIZE) / 2

/** Set by a bar on light grey (a sheet's header, a grouped page). Nothing reads it since the buttons lost their fill; removed separately. */
export const NavBarButtonOnSheetContext = createContext(false)
/** In the side strip: a button on its own has its own face, and one in the shared capsule none. */
const AloneInRailContext = createContext(false)
/** In the side strip, whose buttons are a size larger; `main` is its last one, filled in the accent. */
const InRailContext = createContext<'rail' | 'main' | null>(null)

type IconProps = { size?: number; color?: string; strokeWidth?: number }

type NavBarButtonProps = {
  ref?: Ref<HostInstance>
  icon: ComponentType<IconProps>
  /** A two-state button's other icon, cross-faded with `icon`. */
  swap?: { icon: ComponentType<IconProps>; shown: boolean }
  accessibilityLabel: string
  onPress: () => void
  size?: number
  /** The screen or panel this button opens is showing. */
  active?: boolean
  /** It turns `active` on and off by itself, e.g. a filter; screen readers say which. */
  toggle?: boolean
  disabled?: boolean
  /** Work it started is still running, e.g. a refresh; screen readers say so. */
  busy?: boolean
  /** The icon's colour, e.g. a PR state's. */
  iconColor?: string
  /** A hold offers more; its hint tells a screen reader what. */
  onLongPress?: () => void
  accessibilityHint?: string
  /** A count on its corner, e.g. the filters applied. */
  badge?: ReactNode
}

/**
 * A top-bar button: a bare icon, filled only while what it opens is showing.
 * `ref` is the 36 pt button, so menus anchor to what the eye sees, not the larger target.
 */
export function NavBarButton({
  ref,
  icon: Icon,
  swap,
  accessibilityLabel,
  onPress,
  onLongPress,
  accessibilityHint,
  badge,
  size: ownSize,
  active = false,
  toggle = false,
  disabled = false,
  busy = false,
  iconColor
}: NavBarButtonProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const alone = useContext(AloneInRailContext)
  const inRail = useContext(InRailContext)
  const railButton = useSideRailButton()
  const main = inRail === 'main'
  // The main action keeps its colour while its work runs, as a page's own button does.
  const dimmed = disabled && !(busy && main)
  const size = ownSize ?? (inRail ? railButton.size : NAV_BAR_BUTTON_SIZE)
  const iconSize = Icon === ChevronLeft ? BACK_ICON_SIZE : NAV_BAR_ICON_SIZE
  const draw = (Drawn: ComponentType<IconProps>) => (
    <Drawn
      size={iconSize}
      color={
        // As the strip's picked tab.
        inRail && active
          ? colors.accentBlue
          : (iconColor ?? (main && !dimmed ? colors.onAccent : colors.textPrimary))
      }
      strokeWidth={(ICON_STROKE * LUCIDE_BOX) / iconSize}
    />
  )
  return (
    <Pressable
      {...(Icon === ChevronLeft && MOVES_ON)}
      // Keep opacity on Pressable (collapsable={false}) so pressing never reparents children during Android Fabric screen pops.
      style={({ pressed }) => [styles.target, pressed && styles.pressed, dimmed && styles.disabled]}
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityHint={accessibilityHint}
      // A screen reader can't hold a button; it finds the same thing in the actions menu.
      accessibilityActions={
        onLongPress && accessibilityHint
          ? [{ name: 'longpress', label: accessibilityHint }]
          : undefined
      }
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'longpress') {
          onLongPress?.()
        }
      }}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, selected: active, busy }}
      aria-pressed={toggle ? active : undefined}
      // react-native-web maps aria-busy but not accessibilityState.busy.
      aria-busy={busy || undefined}
    >
      <View
        ref={ref}
        collapsable={false}
        style={[
          styles.button,
          size !== NAV_BAR_BUTTON_SIZE && { width: size, height: size },
          inRail && styles.round,
          alone && styles.face,
          active && (inRail ? { backgroundColor: colors.translucentFill } : styles.active),
          main && (dimmed ? styles.mainOff : styles.main)
        ]}
      >
        {swap ? (
          <>
            <SwapFace shown={!swap.shown} style={styles.swapFace}>
              {draw(Icon)}
            </SwapFace>
            <SwapFace shown={swap.shown} style={styles.swapFace}>
              {draw(swap.icon)}
            </SwapFace>
          </>
        ) : (
          draw(Icon)
        )}
        {badge ? <View style={styles.badge}>{badge}</View> : null}
      </View>
    </Pressable>
  )
}

/** The look of a strip button for a control that keeps its own press rules, e.g. a composer's; null anywhere else. */
export function useRailButtonStyle(filled = false): StyleProp<ViewStyle> | null {
  const styles = useThemedStyles(stylesSheet)
  const inRail = useContext(InRailContext)
  const { size } = useSideRailButton()
  return (
    inRail && [
      styles.button,
      styles.round,
      styles.face,
      filled && styles.main,
      { width: size, height: size }
    ]
  )
}

const barButtonTypes = new Set<unknown>([NavBarButton])

/** Lets a component that draws one NavBarButton share a bar's capsule with its neighbours. */
export function asNavBarButton<T>(component: T): T {
  barButtonTypes.add(component)
  return component
}

/** Back; none on a page with the list it came from beside it. */
export const backButton = (onBack: (() => void) | null, label: string): ReactNode =>
  onBack ? (
    <NavBarButton icon={ChevronLeft} accessibilityLabel={label} onPress={onBack} />
  ) : undefined

function flatten(node: ReactNode): ReactNode[] {
  return Children.toArray(node).flatMap((child) =>
    isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment
      ? flatten(child.props.children)
      : [child]
  )
}

/** Whether a bar's side needs room for one button at most; a component of unknown width counts as more. */
export function fitsOneButton(side: ReactNode): boolean {
  const [first, ...rest] = flatten(side)
  return (
    rest.length === 0 &&
    (first === undefined || (isValidElement(first) && barButtonTypes.has(first.type)))
  )
}

/** The buttons at one side of a bar. In the side strip two or more share a capsule, and one has its own face. */
export function NavBarButtonGroup({
  children,
  rail = false,
  main = false
}: {
  children: ReactNode
  /** Stood on end in the side strip. */
  rail?: boolean
  /** The strip's last button, the one main action. */
  main?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const parts = flatten(children)
  const railButton = useSideRailButton()
  const shared =
    rail &&
    parts.length > 1 &&
    parts.every((part) => isValidElement(part) && barButtonTypes.has(part.type))
  // One tree either way, so a button that gains a neighbour keeps its state, such as an open menu.
  return (
    <View
      collapsable={false}
      style={
        !rail
          ? styles.row
          : shared
            ? [styles.face, styles.round, styles.railGroup, { gap: railButton.gap }]
            : styles.railApart
      }
    >
      <InRailContext value={main ? 'main' : rail ? 'rail' : null}>
        <AloneInRailContext value={rail && !shared}>{parts}</AloneInRailContext>
      </InRailContext>
    </View>
  )
}

/** One button of the strip's shared capsule, drawn by its own screen. */
export function RailTool({ children }: { children: ReactNode }) {
  return (
    <InRailContext value="rail">
      <AloneInRailContext value={false}>{children}</AloneInRailContext>
    </InRailContext>
  )
}

/** The capsule those buttons share, and a terminal's keys. */
export function RailCapsule({
  ref,
  style,
  children
}: {
  ref?: Ref<HostInstance>
  style?: StyleProp<ViewStyle>
  children?: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const { gap } = useSideRailButton()
  return (
    <View ref={ref} style={[styles.face, styles.round, styles.railGroup, { gap }, style]}>
      {children}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  target: { padding: TARGET_PAD, margin: -TARGET_PAD },
  button: {
    width: NAV_BAR_BUTTON_SIZE,
    height: NAV_BAR_BUTTON_SIZE,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center'
  },
  round: { borderRadius: radii.pill },
  face: {
    backgroundColor: colors.sheetGroup,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 1,
    minWidth: 0
  },
  railGroup: { flexDirection: 'column', alignItems: 'center' },
  railApart: { flexDirection: 'column', alignItems: 'center', gap: spacing.md },
  badge: { position: 'absolute', top: -3, right: -3 },
  main: { backgroundColor: colors.accentBlue, borderColor: 'transparent' },
  mainOff: { backgroundColor: colors.translucentFill, borderColor: 'transparent' },
  swapFace: { position: 'absolute' },
  active: {
    backgroundColor: colors.cardPillFill
  },
  pressed: {
    opacity: feedback.pressedOpacity
  },
  disabled: {
    opacity: feedback.disabledOpacity
  }
}))
