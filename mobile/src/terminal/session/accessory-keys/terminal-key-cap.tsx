import type { ReactNode } from 'react'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { cn, MotionSurface } from '../../../ui/primitives'
import { pressFillStyle, pressScaleStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'

// Not in Paper: a terminal key's cap, drawn as a control tile (fill, pressed fill-pressed).
// `brand` is a held or locked modifier, `selected` an open panel (IconButton's selected toggle),
// `primary` the agent's accept key, `clear` a bare toolbar item (IconButton's plain).
export type KeyCapTone = 'fill' | 'brand' | 'selected' | 'primary' | 'clear'

export function KeyCap({
  pressed,
  tone = 'fill',
  disabled = false,
  className,
  children
}: {
  pressed: boolean
  tone?: KeyCapTone
  disabled?: boolean
  className?: string
  children: ReactNode
}) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const style =
    tone === 'primary'
      ? pressScaleStyle(pressed, reduceMotion)
      : tone === 'brand'
        ? pressFillStyle(pressed, colors.brandPressed, colors.brand)
        : tone === 'selected'
          ? pressFillStyle(pressed, colors.brandSubtlePressed, colors.brandSubtle)
          : tone === 'clear'
            ? pressFillStyle(pressed, colors.fillPressed)
            : pressFillStyle(pressed, colors.fillPressed, colors.fill)
  return (
    <MotionSurface
      className={cn(
        'flex-row items-center justify-center',
        tone === 'primary' && 'bg-primary',
        className
      )}
      // Paper's disabled control dim (Switch): 50%, set with the press style that also owns opacity.
      style={disabled ? { ...style, opacity: 0.5 } : style}
    >
      {children}
    </MotionSurface>
  )
}
