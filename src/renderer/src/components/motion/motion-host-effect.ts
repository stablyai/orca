import type { MotionPresetSpec, MotionRect } from '#shared/motion/motion-presets'
import {
  MOTION_EASING_CSS,
  type MotionFadeEffect,
  type MotionGlowEffect,
  type MotionIndicatorRadius,
  type MotionScaleEffect,
  type MotionSlideMagneticEffect
} from '#shared/motion/motion-effect-protocol'
import type {
  MotionSwitchEffect as MotionSwitchEffectRunner,
  MotionSwitchEffectContext
} from './motion-indicator-engine'
import { runIconSwitchEffect } from './motion-icon-effect'

const RADIUS_CSS: Record<MotionIndicatorRadius, string> = {
  sm: 'var(--radius-sm)',
  md: 'var(--radius-md)',
  lg: 'var(--radius-lg)'
}

const DEFAULT_FILL = 'var(--color-pill-active-bg)'

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t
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

function colorMix(color: string, percent: number, other = 'transparent'): string {
  return `color-mix(in srgb, ${color} ${Math.round(clamp(percent, 0, 100))}%, ${other})`
}

function rectBetween(from: MotionRect, to: MotionRect, t: number): MotionRect {
  return {
    x: lerp(from.x, to.x, t),
    y: lerp(from.y, to.y, t),
    width: lerp(from.width, to.width, t),
    height: lerp(from.height, to.height, t)
  }
}

function translate(rect: MotionRect, scaleX: number): string {
  return `translate3d(${rect.x}px, ${rect.y}px, 0) scaleX(${scaleX})`
}

function translateScaled(rect: MotionRect, scale: number): string {
  return `translate3d(${rect.x}px, ${rect.y}px, 0) scale(${scale})`
}

function selectionChrome(preset: MotionPresetSpec): {
  background: string
  border: string
  borderRadius: string
  glow: string
} {
  const reduceEffects = document.documentElement.hasAttribute('data-reduce-effects')
  if (preset.kind === 'glow') {
    const color = motionColorCss(preset.color, DEFAULT_FILL)
    const opacity = preset.opacity ?? 0.25
    const spread = preset.spreadPx ?? 8
    return {
      background: colorMix(DEFAULT_FILL, 86),
      border: `inset 0 0 0 1px ${colorMix(DEFAULT_FILL, 60, 'var(--color-foreground, currentColor)')}`,
      borderRadius: RADIUS_CSS.md,
      glow: reduceEffects ? '' : `0 0 ${spread}px ${colorMix(color, opacity * 100)}`
    }
  }
  const indicator = preset.kind === 'slide-magnetic' ? preset.indicator : undefined
  const fill = motionColorCss(indicator?.fill, DEFAULT_FILL)
  const radius = RADIUS_CSS[indicator?.radius ?? 'md']
  const glowSpec = indicator?.glow
  const glow =
    !reduceEffects && glowSpec
      ? `0 0 ${glowSpec.spreadPx ?? 8}px ${colorMix(
          motionColorCss(glowSpec.color, fill),
          (glowSpec.opacity ?? 0.25) * 100
        )}`
      : ''
  return {
    background: colorMix(fill, 86),
    border: `inset 0 0 0 1px ${colorMix(fill, 55, 'var(--color-foreground, currentColor)')}`,
    borderRadius: radius,
    glow
  }
}

/** Host-owned visual chrome: slight brighten on the theme pill token plus a thin hairline. */
export function applyMotionIndicatorChrome(element: HTMLElement, preset: MotionPresetSpec): void {
  const chrome = selectionChrome(preset)
  element.style.backgroundColor = chrome.background
  element.style.borderRadius = chrome.borderRadius
  element.style.boxShadow = chrome.glow ? `${chrome.border}, ${chrome.glow}` : chrome.border
}

function slideMagneticFrames(
  from: MotionRect,
  to: MotionRect,
  preset: MotionSlideMagneticEffect,
  startScaleX: number
): Keyframe[] {
  const min = preset.stretch?.min ?? 1
  const max = Math.max(min, preset.stretch?.max ?? min)
  const midOffset = clamp(preset.stretch?.midOffset ?? 0.62, 0.1, 0.9)
  const midScale = preset.stretch?.midScale ?? 1
  const peak = max
  const mid = clamp(peak * midScale, min, max)
  const fadeFrom = preset.indicator?.fade?.fromOpacity ?? 1
  const fadeTo = preset.indicator?.fade?.toOpacity ?? 1
  const apexOffset = midOffset * 0.5
  const apex = rectBetween(from, to, apexOffset)
  const middle = rectBetween(from, to, midOffset)
  return [
    {
      offset: 0,
      transform: translate(from, startScaleX),
      width: `${from.width}px`,
      height: `${from.height}px`,
      opacity: fadeFrom
    },
    {
      offset: apexOffset,
      transform: translate(apex, peak),
      width: `${apex.width}px`,
      height: `${apex.height}px`,
      opacity: lerp(fadeFrom, fadeTo, apexOffset)
    },
    {
      offset: midOffset,
      transform: translate(middle, mid),
      width: `${middle.width}px`,
      height: `${middle.height}px`,
      opacity: lerp(fadeFrom, fadeTo, midOffset)
    },
    {
      offset: 1,
      transform: translate(to, 1),
      width: `${to.width}px`,
      height: `${to.height}px`,
      opacity: fadeTo
    }
  ]
}

function fadeFrames(from: MotionRect, to: MotionRect, preset: MotionFadeEffect): Keyframe[] {
  const toOpacity = preset.toOpacity ?? 1
  return [
    {
      offset: 0,
      transform: translate(from, 1),
      width: `${from.width}px`,
      height: `${from.height}px`,
      opacity: preset.fromOpacity ?? 0.5
    },
    {
      offset: 1,
      transform: translate(to, 1),
      width: `${to.width}px`,
      height: `${to.height}px`,
      opacity: toOpacity
    }
  ]
}

function scaleFrames(from: MotionRect, to: MotionRect, preset: MotionScaleEffect): Keyframe[] {
  const toScale = preset.toScale ?? 1
  return [
    {
      offset: 0,
      transform: translateScaled(from, preset.fromScale ?? 0.92),
      width: `${from.width}px`,
      height: `${from.height}px`,
      opacity: preset.opacity ?? 0.6
    },
    {
      offset: 1,
      transform: translateScaled(to, toScale),
      width: `${to.width}px`,
      height: `${to.height}px`,
      opacity: 1
    }
  ]
}

function glowFrames(from: MotionRect, to: MotionRect, preset: MotionGlowEffect): Keyframe[] {
  const reduceEffects = document.documentElement.hasAttribute('data-reduce-effects')
  const middle = rectBetween(from, to, 0.5)
  if (reduceEffects) {
    return [
      {
        offset: 0,
        transform: translate(from, 1),
        width: `${from.width}px`,
        height: `${from.height}px`,
        opacity: 0.6
      },
      {
        offset: 0.5,
        transform: translate(middle, 1),
        width: `${middle.width}px`,
        height: `${middle.height}px`,
        opacity: 1
      },
      {
        offset: 1,
        transform: translate(to, 1),
        width: `${to.width}px`,
        height: `${to.height}px`,
        opacity: 1
      }
    ]
  }
  const color = motionColorCss(preset.color, DEFAULT_FILL)
  const spread = preset.spreadPx ?? 8
  const peak = colorMix(color, (preset.opacity ?? 0.25) * 100)
  const clear = `0 0 0 0 ${colorMix(color, 0)}`
  return [
    {
      offset: 0,
      transform: translate(from, 1),
      width: `${from.width}px`,
      height: `${from.height}px`,
      opacity: 0.6,
      boxShadow: clear
    },
    {
      offset: 0.5,
      transform: translate(middle, 1),
      width: `${middle.width}px`,
      height: `${middle.height}px`,
      opacity: 1,
      boxShadow: `0 0 ${spread}px ${peak}`
    },
    {
      offset: 1,
      transform: translate(to, 1),
      width: `${to.width}px`,
      height: `${to.height}px`,
      opacity: 1,
      boxShadow: clear
    }
  ]
}

/** Dispatches only the host-whitelisted effect kinds; anything unexpected lands without animation. */
export function createHostMotionSwitchEffect(): MotionSwitchEffectRunner {
  return (context: MotionSwitchEffectContext) => {
    const { element, from, to, preset } = context
    const durationMs = clamp(preset.durationMs, 0, 1000)
    if (durationMs <= 0) {
      return null
    }
    applyMotionIndicatorChrome(element, preset)
    let frames: Keyframe[]
    if (preset.kind === 'slide-magnetic') {
      frames = slideMagneticFrames(from, to, preset, context.startScaleX ?? 1)
    } else if (preset.kind === 'fade') {
      frames = fadeFrames(from, to, preset)
    } else if (preset.kind === 'scale') {
      frames = scaleFrames(from, to, preset)
    } else if (preset.kind === 'glow') {
      frames = glowFrames(from, to, preset)
    } else {
      return null
    }
    let indicatorAnimation: Animation
    try {
      indicatorAnimation = element.animate(frames, {
        duration: durationMs,
        easing: MOTION_EASING_CSS[preset.easing],
        fill: 'none'
      })
    } catch {
      return null
    }
    if (preset.kind === 'slide-magnetic') {
      const iconAnimation = runIconSwitchEffect(context, durationMs)
      if (iconAnimation) {
        return [indicatorAnimation, iconAnimation]
      }
    }
    return indicatorAnimation
  }
}
