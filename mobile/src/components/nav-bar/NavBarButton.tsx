import {
  Children,
  Fragment,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useState,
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
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { MOVES_ON } from '../../platform/repeat-tap'
import { SwapFace } from '../motion/ControlSwap'
import { feedback, radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { pressFeedbackStyle } from '../controls/press-feedback'
import { glassSurface } from '../glass/glass-surface'
import { MotionView } from '../motion/css-transition'
import { useSideRailButton } from '../../layout/side-rail-button-size'
import { registerCoverable } from './menu-button-cover'

export const NAV_BAR_BUTTON_SIZE = 44
/** The icon grid: a 22 pt box with a 2 pt line, as the tab count's square. */
export const NAV_BAR_ICON_SIZE = 22
const ICON_STROKE = 2
/** Lucide's chevron fills half its box, so this size draws it 9 x 16 pt. */
const BACK_ICON_SIZE = 28
const LUCIDE_BOX = 24
/** The pad around the button that makes a 44 pt target; pages ignore hitSlop. Negative margins keep the layout. */
const TARGET_PAD = (44 - NAV_BAR_BUTTON_SIZE) / 2

/** Set by a bar on light grey (a sheet's header, a grouped page), whose buttons need a white face. */
export const NavBarButtonOnSheetContext = createContext(false)
/** Where the button sits: `bar` gives it glass of its own, `group` a share of the capsule; elsewhere it is a bare icon. */
const ButtonPlaceContext = createContext<'bar' | 'group' | null>(null)
/** In the side strip, whose buttons are a size larger; `main` is its last one, filled in the accent. */
const InRailContext = createContext<'rail' | 'main' | null>(null)
/** Hides the capsule a `group` button shares, for a menu that stands over it. */
const CoverCapsuleContext = createContext<((covered: boolean) => void) | null>(null)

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
  /** The screen's one commit, e.g. Save: filled in the accent, on its own. */
  prominent?: boolean
  /** A hold offers more; its hint tells a screen reader what. */
  onLongPress?: () => void
  accessibilityHint?: string
  /** A count on its corner, e.g. the filters applied. */
  badge?: ReactNode
}

/**
 * A top-bar button: an icon on a round piece of glass that swells under the finger.
 * `ref` is the button itself, so menus anchor to what the eye sees, not the larger target.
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
  iconColor,
  prominent: ownProminent = false
}: NavBarButtonProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const reduceMotion = useReduceMotion()
  const place = useContext(ButtonPlaceContext)
  const inRail = useContext(InRailContext)
  const railButton = useSideRailButton()
  const prominent = ownProminent || inRail === 'main'
  // The main action keeps its colour while its work runs, as a page's own button does.
  const dimmed = disabled && !(busy && inRail === 'main')
  const size = ownSize ?? (inRail ? railButton.size : NAV_BAR_BUTTON_SIZE)
  const coverCapsule = useContext(CoverCapsuleContext)
  const [covered, setCovered] = useState(false)
  const attach = useCallback(
    (node: HostInstance | null) => {
      if (node) {
        registerCoverable(node, coverCapsule ?? setCovered)
      }
      if (typeof ref === 'function') {
        return ref(node)
      }
      if (ref) {
        ref.current = node
      }
      return undefined
    },
    [ref, coverCapsule]
  )
  const iconSize = Icon === ChevronLeft ? BACK_ICON_SIZE : NAV_BAR_ICON_SIZE
  const draw = (Drawn: ComponentType<IconProps>) => (
    <Drawn
      size={iconSize}
      color={
        // As the strip's picked tab.
        inRail && active
          ? colors.accentBlue
          : (iconColor ?? (prominent && !dimmed ? colors.onAccent : colors.textPrimary))
      }
      strokeWidth={(ICON_STROKE * LUCIDE_BOX) / iconSize}
    />
  )
  return (
    <Pressable
      {...(Icon === ChevronLeft && MOVES_ON)}
      // Keep opacity on Pressable (collapsable={false}) so pressing never reparents children during Android Fabric screen pops.
      style={[styles.target, dimmed && styles.disabled, covered && styles.covered]}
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
      {({ pressed }) => (
        <MotionView
          ref={attach}
          collapsable={false}
          style={[
            styles.button,
            size !== NAV_BAR_BUTTON_SIZE && { width: size, height: size },
            place === 'bar' && styles.glass,
            active && (inRail ? { backgroundColor: colors.translucentFill } : styles.active),
            prominent && (dimmed ? styles.prominentOff : styles.prominent),
            pressFeedbackStyle('glass', pressed, { fill: colors.translucentFill, reduceMotion })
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
        </MotionView>
      )}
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
      styles.glass,
      filled && styles.prominent,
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

/** A bar's side: two or more buttons share one capsule of glass, as iOS groups them; anything else stands alone. */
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
  const [covered, setCovered] = useState(false)
  const parts = flatten(children)
  const railButton = useSideRailButton()
  const shared =
    parts.length > 1 &&
    parts.every(
      (part) =>
        isValidElement<{ prominent?: boolean }>(part) &&
        barButtonTypes.has(part.type) &&
        !part.props.prominent
    )
  // One tree either way, so a button that gains a neighbour keeps its state, such as an open menu.
  return (
    <View
      collapsable={false}
      style={[
        shared ? [styles.group, styles.glass, covered && styles.covered] : styles.apart,
        rail && (shared ? [styles.railGroup, { gap: railButton.gap }] : styles.railApart)
      ]}
    >
      <InRailContext value={main ? 'main' : rail ? 'rail' : null}>
        <CoverCapsuleContext value={shared ? setCovered : null}>
          <ButtonPlaceContext value={shared ? 'group' : 'bar'}>{parts}</ButtonPlaceContext>
        </CoverCapsuleContext>
      </InRailContext>
    </View>
  )
}

/** One button of the strip's shared capsule, drawn by its own screen. */
export function RailTool({ children }: { children: ReactNode }) {
  return (
    <InRailContext value="rail">
      <ButtonPlaceContext value="group">{children}</ButtonPlaceContext>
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
    <View ref={ref} style={[styles.group, styles.glass, styles.railGroup, { gap }, style]}>
      {children}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  target: { padding: TARGET_PAD, margin: -TARGET_PAD },
  button: {
    width: NAV_BAR_BUTTON_SIZE,
    height: NAV_BAR_BUTTON_SIZE,
    borderRadius: radii.button,
    alignItems: 'center',
    justifyContent: 'center'
  },
  glass: glassSurface('bar', scheme, {
    backgroundColor: colors.sheetGroup,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder
  }),
  group: {
    flexDirection: 'row',
    alignItems: 'center',
    // No side padding, so one button left alone in it is a circle again.
    gap: spacing.xs,
    borderRadius: radii.button
  },
  apart: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 1,
    minWidth: 0
  },
  railGroup: { flexDirection: 'column' },
  railApart: { flexDirection: 'column', gap: spacing.md },
  badge: { position: 'absolute', top: -3, right: -3 },
  // Clear, not gone: it gets the focus back when the menu closes.
  covered: { opacity: 0 },
  prominent: { backgroundColor: colors.accentBlue, borderColor: 'transparent' },
  prominentOff: { backgroundColor: colors.translucentFill, borderColor: 'transparent' },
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
