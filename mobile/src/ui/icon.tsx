import type { ComponentType } from 'react'

// Any stroke icon set that takes size, color and strokeWidth (Lucide today, Hugeicons next).
export type UiIcon = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>

// 1.5 on the 24 grid at every size, so the stroke scales with the icon (1.25 at 20, 1.0 at 16).
// Only a selected tab draws at 2.
export const ICON_STROKE = 1.5
export const SELECTED_ICON_STROKE = 2

export function Icon({
  icon: Glyph,
  size,
  color,
  strokeWidth = ICON_STROKE
}: {
  icon: UiIcon
  size: 16 | 20 | 24 | 32
  color: string
  strokeWidth?: number
}) {
  return <Glyph size={size} color={color} strokeWidth={strokeWidth} />
}
