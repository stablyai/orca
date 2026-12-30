import { createContext, type ComponentType, type ReactNode, type Ref } from 'react'
import { Pressable, View, type HostInstance } from 'react-native'
import { ChevronLeft } from 'lucide-react-native'
import { cssTransition, MotionView } from '../motion/css-transition'
import { MOTION_ROLES } from '../motion/motion-roles'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { feedback, radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

export const NAV_BAR_BUTTON_SIZE = 36
/** The icon grid: a 22 pt box with a 2 pt line, as the tab count's square. */
export const NAV_BAR_ICON_SIZE = 22
const ICON_STROKE = 2
/** Lucide's chevron fills half its box, so this size draws it 9 x 16 pt. */
const BACK_ICON_SIZE = 28
const LUCIDE_BOX = 24
/** The pad around the button that makes a 44 pt target; pages ignore hitSlop. Negative margins keep the 36 pt layout. */
const TARGET_PAD = spacing.xs

/** Set by a bar on light grey (a sheet's header, a grouped page). Nothing reads it since the buttons lost their fill; removed separately. */
export const NavBarButtonOnSheetContext = createContext(false)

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
  disabled?: boolean
  /** Work it started is still running, e.g. a refresh; screen readers say so. */
  busy?: boolean
  /** The icon's colour, e.g. a PR state's. */
  iconColor?: string
}

// A top-bar button: a bare icon, filled only while what it opens is showing.
// `ref` is the 36 pt button, so menus anchor to what the eye sees, not the larger target.
export function NavBarButton({
  ref,
  icon: Icon,
  swap,
  accessibilityLabel,
  onPress,
  size = NAV_BAR_BUTTON_SIZE,
  active = false,
  disabled = false,
  busy = false,
  iconColor
}: NavBarButtonProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const iconSize = Icon === ChevronLeft ? BACK_ICON_SIZE : NAV_BAR_ICON_SIZE
  const draw = (Drawn: ComponentType<IconProps>) => (
    <Drawn
      size={iconSize}
      color={iconColor ?? colors.textPrimary}
      strokeWidth={(ICON_STROKE * LUCIDE_BOX) / iconSize}
    />
  )
  return (
    <Pressable
      // Keep opacity on Pressable (collapsable={false}) so pressing never reparents children during Android Fabric screen pops.
      style={({ pressed }) => [
        styles.target,
        pressed && styles.pressed,
        disabled && styles.disabled
      ]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, selected: active, busy }}
    >
      <View
        ref={ref}
        collapsable={false}
        style={[
          styles.button,
          size !== NAV_BAR_BUTTON_SIZE && { width: size, height: size },
          active && styles.active
        ]}
      >
        {swap ? (
          <>
            <SwapLayer shown={!swap.shown}>{draw(Icon)}</SwapLayer>
            <SwapLayer shown={swap.shown}>{draw(swap.icon)}</SwapLayer>
          </>
        ) : (
          draw(Icon)
        )}
      </View>
    </Pressable>
  )
}

function SwapLayer({ shown, children }: { shown: boolean; children: ReactNode }) {
  const styles = useThemedStyles(stylesSheet)
  const { ms, fromScale } = MOTION_ROLES.controlSwap
  const reduceMotion = useReduceMotion()
  const scale = shown || reduceMotion ? 1 : fromScale
  return (
    <MotionView
      style={[
        styles.swapLayer,
        { opacity: shown ? 1 : 0, transform: [{ scale }] },
        cssTransition(['opacity', 'transform'], ms, EASE_OUT)
      ]}
    >
      {children}
    </MotionView>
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
  swapLayer: { position: 'absolute' },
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
