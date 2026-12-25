import type { IconSvgObject } from '@hugeicons/core-free-icons/types'
import { createElement, type ComponentType } from 'react'
import { Platform, StyleSheet } from 'react-native'
import Svg, { Circle, Ellipse, Path, Rect } from 'react-native-svg'
import type { UiColorName } from '../theme/tokens'
import { useUiColors } from '../theme/ui-theme'

// 16, 20 and 24; 32 only in empty states.
export type IconSize = 16 | 20 | 24 | 32

// The board's state → colour table. Selected tab is the `selected` flag.
const TONE_COLOR = {
  default: 'foreground',
  secondary: 'mutedForeground',
  destructive: 'dangerText',
  disabled: 'faintForeground',
  // Banner icons take their title's colour; the toast's success mark is the solid green.
  infoText: 'infoText',
  warningText: 'warningText',
  successText: 'successText',
  success: 'success',
  // Icons inside buttons take the label's colour.
  brandText: 'brandText',
  primaryForeground: 'primaryForeground'
} as const satisfies Record<string, UiColorName>

export type IconTone = keyof typeof TONE_COLOR

// Every element type the free set draws with.
const SHAPES: Record<string, ComponentType<object>> = {
  path: Path,
  circle: Circle,
  ellipse: Ellipse,
  rect: Rect
}

const SELECTED_STROKE_WIDTH = 2

// The page's <svg> shrinks in a crowded row by default; icons keep their size, as Paper draws them.
const styles = StyleSheet.create({ icon: { flexShrink: 0 } })

// Native Svg skips View's aria-* mapping, so native gets the accessibility* props and the page gets aria-*.
function a11yProps(label: string | undefined) {
  if (Platform.OS === 'web') {
    return label ? { role: 'img' as const, 'aria-label': label } : { 'aria-hidden': true }
  }
  return label
    ? { accessible: true, role: 'img' as const, accessibilityLabel: label }
    : {
        accessibilityElementsHidden: true,
        importantForAccessibility: 'no-hide-descendants' as const
      }
}

export type IconProps = {
  icon: IconSvgObject
  size: IconSize
  tone?: IconTone
  // Tab bar only: stroke 2 in brand, Material's fallback for a set with no filled icons.
  selected?: boolean
  // Without a label the icon is hidden from screen readers.
  label?: string
}

export function Icon({
  icon,
  size,
  tone = 'default',
  selected = false,
  label
}: IconProps): React.JSX.Element {
  const colors = useUiColors()
  // The 24 viewBox scales the native 1.5 stroke with size, as the board asks (no absoluteStrokeWidth).
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      style={styles.icon}
      fill="none"
      color={selected ? colors.brand : colors[TONE_COLOR[tone]]}
      {...a11yProps(label)}
    >
      {icon.map(([tag, attrs], index) =>
        createElement(SHAPES[tag], {
          ...attrs,
          key: index,
          ...(selected ? { strokeWidth: SELECTED_STROKE_WIDTH } : null)
        })
      )}
    </Svg>
  )
}
