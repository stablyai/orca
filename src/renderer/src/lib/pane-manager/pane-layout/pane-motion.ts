import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'

const timing = { duration: 210, easing: 'cubic-bezier(0.22, 0.7, 0.25, 1)' }
const active = new WeakMap<HTMLElement, () => void>()
export type PaneFrame = [HTMLElement, Keyframe, Keyframe]

export function isPaneMotionActive(root: HTMLElement): boolean {
  return active.has(root)
}

export function cancelPaneMotion(root: HTMLElement): void {
  active.get(root)?.()
}

export function queuePaneMotion(root: HTMLElement, measure: () => PaneFrame[]): void {
  cancelPaneMotion(root)
  if (!root.isConnected || readPrefersReducedMotion()) {
    return
  }
  const animations: Animation[] = []
  const cancel = (): void => {
    root.removeEventListener('pointerdown', cancel, true)
    if (active.get(root) === cancel) {
      active.delete(root)
    }
    for (const animation of animations) {
      animation.cancel()
    }
  }
  active.set(root, cancel)
  // Measure after the complete host frame or React commit, before the first paint.
  queueMicrotask(() => {
    if (active.get(root) !== cancel) {
      return
    }
    for (const [el, start, end] of root.isConnected ? measure() : []) {
      animations.push(el.animate([start, end], timing))
    }
    if (!animations.length) {
      cancel()
      return
    }
    root.addEventListener('pointerdown', cancel, true)
    animations[0]!.onfinish = cancel
  })
}

// Clip live content at the moving edge without fitting the PTY on each frame.
export function holdPaneSize(
  el: HTMLElement,
  { width, height } = el.getBoundingClientRect()
): PaneFrame {
  const fixed = { width: `${width}px`, height: `${height}px`, flex: 'none' }
  return [el, fixed, fixed]
}

export function revealPane(
  el: HTMLElement,
  from: DOMRect,
  role: 'anchor' | 'content' = 'content',
  to = el.getBoundingClientRect()
): PaneFrame {
  const left = Math.max(0, from.left - to.left)
  const top = Math.max(0, from.top - to.top)
  // The body anchor positions the overlay, so only translate the content itself.
  const x = role === 'anchor' ? 0 : left
  const y = role === 'anchor' ? 0 : top
  const right = Math.max(0, to.right - from.right) + x
  const bottom = Math.max(0, to.bottom - from.bottom) + y
  const clipPath = `inset(${top - y}px ${right}px ${bottom}px ${left - x}px)`
  return [
    el,
    { clipPath, translate: `${x}px ${y}px` },
    { clipPath: 'inset(0px)', translate: '0px 0px' }
  ]
}

// Only ancestors on the restored path were maximized. Keep sibling subtrees in proportion.
export function unfoldPane(
  root: HTMLElement,
  target: HTMLElement,
  splitSelector: string
): PaneFrame[] {
  const frames: PaneFrame[] = []
  let branch = target
  while (branch !== root && branch.parentElement) {
    const split = branch.parentElement
    if (split.matches(splitSelector)) {
      const axis = getComputedStyle(split).flexDirection === 'row' ? 'width' : 'height'
      for (const child of [split.firstElementChild, split.lastElementChild]) {
        if (child instanceof HTMLElement) {
          const size = child.getBoundingClientRect()[axis]
          // The split itself may start wider than its final size inside another split.
          const grow = child === branch ? 1 : 0
          frames.push([
            child,
            { flex: `${grow} 1 0px`, minWidth: 0 },
            { flex: `${grow} 1 ${size}px`, minWidth: 0 }
          ])
        }
      }
    }
    branch = split
  }
  return frames
}

export function preparePaneZoom(root: HTMLElement, target: HTMLElement, restoring: boolean): void {
  cancelPaneMotion(root)
  if (readPrefersReducedMotion()) {
    return
  }
  const before = target.getBoundingClientRect()
  if (!before.width || !before.height) {
    return
  }
  queuePaneMotion(root, () => {
    if (!root.contains(target)) {
      return []
    }
    return restoring
      ? [
          ...unfoldPane(root, target, '.pane-split'),
          ...Array.from(root.querySelectorAll<HTMLElement>('.xterm-container'), (terminal) =>
            holdPaneSize(terminal)
          )
        ]
      : [revealPane(target, before)]
  })
}
