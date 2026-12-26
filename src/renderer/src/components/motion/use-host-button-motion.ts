import { useCallback, useEffect, useRef } from 'react'
import type React from 'react'
import {
  MOTION_EASING_CSS,
  type MotionHoverEffect,
  type MotionPressEffect
} from '#shared/motion/motion-effect-protocol'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'

export type HostButtonMotionEffects = {
  press?: MotionPressEffect
  hover?: MotionHoverEffect
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function motionColorCss(value: string | undefined, fallback: string): string {
  if (!value) {
    return fallback
  }
  if (value.startsWith('token:')) {
    return `var(${value.slice('token:'.length)})`
  }
  return value
}

type MotionButtonHandlers = {
  onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void
  onPointerUp: (event: React.PointerEvent<HTMLButtonElement>) => void
  onPointerCancel: (event: React.PointerEvent<HTMLButtonElement>) => void
  onPointerEnter: (event: React.PointerEvent<HTMLButtonElement>) => void
  onPointerLeave: (event: React.PointerEvent<HTMLButtonElement>) => void
}

export type HostButtonMotionOptions = {
  /** dnd-kit is moving the button; its inline transform must win over press feedback. */
  dragging?: boolean
}

function safeAnimate(
  element: HTMLElement,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions
): Animation | null {
  if (typeof element.animate !== 'function') {
    return null
  }
  try {
    return element.animate(keyframes, options)
  } catch {
    return null
  }
}

function pressVisualTarget(button: HTMLButtonElement): HTMLElement {
  return button.querySelector<HTMLElement>('[data-motion-visual-layer]') ?? button
}

/** Host-run press/hover feedback for the button's own composited layer; never alters its layout box. */
export function useHostButtonMotion(
  effects: HostButtonMotionEffects | undefined,
  options?: HostButtonMotionOptions
): MotionButtonHandlers {
  const reducedMotion = usePrefersReducedMotion()
  const pressAnimation = useRef<Animation | null>(null)
  const hoverAnimation = useRef<Animation | null>(null)
  const press = effects?.press
  const hover = effects?.hover
  const dragging = options?.dragging === true

  const stopPress = useCallback(() => {
    pressAnimation.current?.cancel()
    pressAnimation.current = null
  }, [])

  const stopHover = useCallback(() => {
    hoverAnimation.current?.cancel()
    hoverAnimation.current = null
  }, [])

  useEffect(
    () => () => {
      stopPress()
      stopHover()
    },
    [stopPress, stopHover]
  )

  useEffect(() => {
    if (dragging || reducedMotion) {
      stopPress()
      stopHover()
    }
  }, [dragging, reducedMotion, stopPress, stopHover])

  useEffect(() => {
    stopPress()
  }, [press, reducedMotion, stopPress])

  useEffect(() => {
    stopHover()
  }, [hover, reducedMotion, stopHover])

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      stopPress()
      if (dragging || reducedMotion || !press || event.button !== 0) {
        return
      }
      const scale = clamp(press.scale, 0.85, 1)
      const duration = clamp(press.durationMs, 0, 1000)
      if (duration <= 0) {
        return
      }
      pressAnimation.current = safeAnimate(
        pressVisualTarget(event.currentTarget),
        [{ transform: 'scale(1)' }, { transform: `scale(${scale})` }],
        {
          duration,
          easing: MOTION_EASING_CSS[press.easing],
          fill: 'forwards'
        }
      )
    },
    [dragging, press, reducedMotion, stopPress]
  )

  const onPointerUp = useCallback(() => {
    stopPress()
  }, [stopPress])

  const onPointerEnter = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      stopHover()
      if (
        dragging ||
        reducedMotion ||
        !hover ||
        document.documentElement.hasAttribute('data-reduce-effects')
      ) {
        return
      }
      const duration = clamp(hover.durationMs, 0, 1000)
      if (duration <= 0) {
        return
      }
      const color = motionColorCss(hover.color, 'var(--color-pill-active-bg)')
      const opacity = Math.round(clamp(hover.opacity ?? 0.22, 0, 1) * 100)
      const spread = clamp(hover.spreadPx ?? 8, 0, 32)
      hoverAnimation.current = safeAnimate(
        event.currentTarget,
        [
          { boxShadow: `0 0 0 0 color-mix(in srgb, ${color} 0%, transparent)` },
          {
            boxShadow: `0 0 ${spread}px color-mix(in srgb, ${color} ${opacity}%, transparent)`
          }
        ],
        { duration, easing: MOTION_EASING_CSS[hover.easing], fill: 'forwards' }
      )
    },
    [dragging, hover, reducedMotion, stopHover]
  )

  const onPointerLeave = useCallback(() => {
    stopHover()
    stopPress()
  }, [stopHover, stopPress])

  return {
    onPointerDown,
    onPointerUp,
    onPointerCancel: onPointerUp,
    onPointerEnter,
    onPointerLeave
  }
}
