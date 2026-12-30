import { MOTION_EASING_CSS } from '#shared/motion/motion-effect-protocol'
import type { MotionSwitchEffectContext } from './motion-indicator-engine'

export function runIconSwitchEffect(
  context: MotionSwitchEffectContext,
  durationMs: number
): Animation | null {
  const { preset, target } = context
  if (preset.kind !== 'slide-magnetic' || !preset.icon || !target) {
    return null
  }
  const scale = preset.icon.scale
  const opacity = preset.icon.opacity
  const scaleMoves = scale && (scale.from !== scale.to || scale.from !== 1)
  const opacityMoves = opacity && (opacity.from !== opacity.to || opacity.from !== 1)
  if (!scaleMoves && !opacityMoves) {
    return null
  }
  const icon = target.querySelector<HTMLElement>('svg') ?? target
  const fromScale = scale?.from ?? 1
  const toScale = scale?.to ?? 1
  const fromOpacity = opacity?.from ?? 1
  const toOpacity = opacity?.to ?? 1
  try {
    return icon.animate(
      [
        { offset: 0, transform: `scale(${fromScale})`, opacity: fromOpacity },
        { offset: 1, transform: `scale(${toScale})`, opacity: toOpacity }
      ],
      {
        duration: durationMs,
        easing: MOTION_EASING_CSS[preset.easing],
        fill: 'none'
      }
    )
  } catch {
    return null
  }
}
