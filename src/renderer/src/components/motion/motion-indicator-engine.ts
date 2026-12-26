import type { MotionPresetSpec, MotionRect, MotionTargetId } from '#shared/motion/motion-presets'
import { getMotionTargetAdapter } from './motion-target-adapter'
import { applyMotionIndicatorChrome } from './motion-host-effect'

export type MotionIndicatorInput = {
  targetId: MotionTargetId
  activeKey: string
  preset: MotionPresetSpec
  reducedMotion: boolean
}

export type MotionSwitchEffectContext = {
  element: HTMLElement
  from: MotionRect
  to: MotionRect
  preset: MotionPresetSpec
  target: HTMLElement | null
  container: HTMLElement | null
  startScaleX: number
}

export type MotionSwitchEffect = (
  context: MotionSwitchEffectContext
) => Animation | readonly Animation[] | null

function measureTarget(target: HTMLElement, container: HTMLElement): MotionRect {
  let x = 0
  let y = 0
  let node: HTMLElement | null = target
  while (node && node !== container) {
    x += node.offsetLeft
    y += node.offsetTop
    node = node.offsetParent instanceof HTMLElement ? node.offsetParent : null
  }
  if (node !== container) {
    const targetRect = target.getBoundingClientRect()
    const containerRect = container.getBoundingClientRect()
    return {
      x: targetRect.left - containerRect.left,
      y: targetRect.top - containerRect.top,
      width: targetRect.width,
      height: targetRect.height
    }
  }
  return { x, y, width: target.offsetWidth, height: target.offsetHeight }
}

function readCurrentRect(element: HTMLElement, fallback: MotionRect): MotionRect {
  const style = window.getComputedStyle(element)
  const width = Number.parseFloat(style.width)
  const height = Number.parseFloat(style.height)
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    return fallback
  }
  const matrix =
    style.transform && style.transform !== 'none' ? new DOMMatrixReadOnly(style.transform) : null
  return {
    x: matrix ? matrix.m41 : fallback.x,
    y: matrix ? matrix.m42 : fallback.y,
    width,
    height
  }
}

function readCurrentScaleX(element: HTMLElement): number {
  const transform = window.getComputedStyle(element).transform
  if (!transform || transform === 'none') {
    return 1
  }
  try {
    const scaleX = new DOMMatrixReadOnly(transform).a
    return Number.isFinite(scaleX) && scaleX > 0 ? scaleX : 1
  } catch {
    return 1
  }
}

function rectEquals(a: MotionRect, b: MotionRect): boolean {
  return (
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  )
}

function applyRect(element: HTMLElement, rect: MotionRect): void {
  element.style.width = `${rect.width}px`
  element.style.height = `${rect.height}px`
  element.style.transform = `translate3d(${rect.x}px, ${rect.y}px, 0)`
}

export class MotionIndicatorEngine {
  private node: HTMLElement | null = null
  private container: HTMLElement | null = null
  private placed: MotionRect | null = null
  private lastActiveKey: string | null = null
  private animations: Animation[] = []
  private observer: ResizeObserver | null = null
  private input: MotionIndicatorInput
  private readonly effect: MotionSwitchEffect | null

  constructor(input: MotionIndicatorInput, effect: MotionSwitchEffect | null = null) {
    this.input = input
    this.effect = effect
  }

  update(input: MotionIndicatorInput): void {
    this.input = input
    this.sync(true)
  }

  attach(node: HTMLElement | null): (() => void) | undefined {
    this.detachNode()
    if (!node) {
      return undefined
    }
    this.node = node
    this.container = node.parentElement
    const container = this.container
    if (container) {
      const adapter = getMotionTargetAdapter(this.input.targetId)
      const observer = new ResizeObserver(() => this.sync(false))
      observer.observe(container)
      for (const child of Array.from(container.children)) {
        if (!child.hasAttribute(adapter.indicatorAttribute)) {
          observer.observe(child)
        }
      }
      this.observer = observer
    }
    this.sync(true)
    return () => {
      if (this.node === node) {
        this.detachNode()
      }
    }
  }

  destroy(): void {
    this.detachNode()
  }

  private detachNode(): void {
    this.observer?.disconnect()
    this.observer = null
    this.cancelAnimations()
    this.placed = null
    this.lastActiveKey = null
    this.node = null
    this.container = null
  }

  private cancelAnimations(): void {
    for (const animation of this.animations) {
      animation.cancel()
    }
    this.animations = []
  }

  private sync(animate: boolean): void {
    const indicator = this.node
    const container = this.container
    if (!indicator || !container) {
      return
    }
    const { targetId, activeKey, preset, reducedMotion } = this.input
    const adapter = getMotionTargetAdapter(targetId)
    const activeChanged = this.lastActiveKey !== null && this.lastActiveKey !== activeKey
    this.lastActiveKey = activeKey
    applyMotionIndicatorChrome(indicator, preset)
    const target = container.querySelector<HTMLElement>(adapter.anchorSelector)
    if (!target) {
      this.cancelAnimations()
      this.placed = null
      indicator.style.display = 'none'
      return
    }
    const next = measureTarget(target, container)
    if (
      !animate &&
      !reducedMotion &&
      indicator.style.display !== 'none' &&
      this.placed !== null &&
      rectEquals(this.placed, next)
    ) {
      return
    }
    indicator.style.display = ''
    const from = this.placed
    if (animate && activeChanged && from && !reducedMotion) {
      const running = this.animations.some((animation) => animation.playState === 'running')
      const start = running ? readCurrentRect(indicator, from) : from
      const startScaleX = running ? readCurrentScaleX(indicator) : 1
      this.cancelAnimations()
      applyRect(indicator, next)
      const started = this.startSwitchAnimation(
        indicator,
        start,
        next,
        preset,
        target,
        container,
        startScaleX
      )
      this.animations = started ? (Array.isArray(started) ? [...started] : [started]) : []
    } else {
      this.cancelAnimations()
      applyRect(indicator, next)
    }
    this.placed = next
  }

  private startSwitchAnimation(
    indicator: HTMLElement,
    from: MotionRect,
    to: MotionRect,
    preset: MotionPresetSpec,
    target: HTMLElement,
    container: HTMLElement,
    startScaleX: number
  ): Animation | readonly Animation[] | null {
    if (!this.effect) {
      return null
    }
    try {
      return this.effect({
        element: indicator,
        from,
        to,
        preset,
        target,
        container,
        startScaleX
      })
    } catch {
      return null
    }
  }
}
