import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import {
  createWheelLiquid,
  pillAnchor,
  type WheelFrame,
  type WheelPhase
} from './gamepad-wheel-liquid'
import { findStandardGamepad } from './standard-gamepad'

const MAX_FRAME_SECONDS = 0.05

function setAttributes(element: Element | null, attributes: Record<string, number | string>): void {
  for (const [name, value] of Object.entries(attributes)) {
    element?.setAttribute(name, String(value))
  }
}

function paint(root: HTMLElement, { disc, edge, drop, filled, strand, pills }: WheelFrame): void {
  setAttributes(root.querySelector('[data-wheel-disc]'), { d: disc })
  setAttributes(root.querySelector('[data-wheel-edge]'), { d: edge })
  setAttributes(root.querySelector('[data-wheel-drop]'), {
    x: drop.x - drop.width / 2,
    y: drop.y - drop.height / 2,
    width: drop.width,
    height: drop.height,
    rx: drop.height / 2
  })
  setAttributes(root.querySelector('[data-wheel-strand]'), { d: strand })
  for (const element of root.querySelectorAll<HTMLElement>('[data-wheel-pill]')) {
    const index = Number(element.dataset.wheelPill)
    const place = pills[index]
    element.toggleAttribute('data-filled', index === filled)
    if (place) {
      element.style.translate = `${place.x}px ${place.y}px`
      element.style.opacity = String(place.opacity)
      if ('wheelSurface' in element.dataset) {
        element.style.scale = `${place.scale.x} ${place.scale.y}`
      }
    }
  }
}

/** Moves the wheel's parts every frame while it is on screen, without rendering React again. */
export function useWheelLiquid({
  sectors,
  slot,
  phase
}: {
  /** The command in each sector, clockwise from straight up. */
  sectors: readonly number[]
  slot: number | null
  phase: WheelPhase
}): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  const still = usePrefersReducedMotion()
  const readInput = useEffectEvent((root: HTMLElement) => {
    const [x = 0, y = 0] = findStandardGamepad()?.axes ?? []
    const pills = [...root.querySelectorAll<HTMLElement>('[data-wheel-surface]')]
      .map((element) => {
        const index = Number(element.dataset.wheelPill)
        const { side, ...anchor } = pillAnchor(sectors.indexOf(index), sectors.length)
        const width = element.offsetWidth
        return { index, pill: { x: anchor.x + (side * width) / 2, y: anchor.y, width } }
      })
      .sort((a, b) => a.index - b.index)
      .map(({ pill }) => pill)
    return { stick: { x, y }, pills, slot, phase }
  })

  useLayoutEffect(() => {
    const root = ref.current
    if (!root) {
      return
    }
    const liquid = createWheelLiquid()
    let last = performance.now()
    let frameId = 0
    const draw = (seconds: number | null): void =>
      paint(root, liquid.step(readInput(root), seconds))
    const onFrame = (now: number): void => {
      frameId = requestAnimationFrame(onFrame)
      const seconds = Math.min(Math.max(0, now - last) / 1000, MAX_FRAME_SECONDS)
      last = now
      draw(still ? null : seconds)
    }
    draw(still ? null : 0)
    frameId = requestAnimationFrame(onFrame)
    return () => cancelAnimationFrame(frameId)
  }, [still])

  return ref
}
