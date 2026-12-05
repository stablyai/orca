import type React from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'

// Shared keyframes for every stepped spinner (main.css); one clock keeps their steps on the same frames.
const SPINNER_ANIMATION_NAME = 'agent-spinner-rotate'
// The stale-review shimmer (text-shimmer.css); unanchored rows each repaint on their own frames.
const SHIMMER_ANIMATION_NAME = 'tw-shimmer'
// The worker chip's dot grid (main.css); every chip's wave lands on the same beat.
const DOT_WAVE_ANIMATION_NAME = 'worker-dock-dot-wave'

// Stepped CSS animations still tick cc every vsync; pause them and drive 12 steps/s from one timer.
const SPINNER_STEPS_PER_SECOND = 12
const SPINNER_STEP_MS = 1000 / SPINNER_STEPS_PER_SECOND
const SPINNER_TICK_INTERVAL_MS = Math.round(SPINNER_STEP_MS)

type RegisteredSpinner = {
  target: Element
  cleanup: () => void
}

const activeSpinners = new Map<Animation, RegisteredSpinner>()
let spinnerStep = 0
let stopSpinnerClock: (() => void) | null = null

function spinnerFrameTimeMs(): number {
  return spinnerStep * SPINNER_STEP_MS + 1
}

function unregisterSpinnerAnimation(animation: Animation): void {
  const entry = activeSpinners.get(animation)
  if (entry === undefined) {
    return
  }
  activeSpinners.delete(animation)
  entry.cleanup()
  if (activeSpinners.size === 0 && stopSpinnerClock !== null) {
    const stop = stopSpinnerClock
    stopSpinnerClock = null
    stop()
  }
}

function syncRegisteredSpinners(advance: boolean): void {
  if (advance) {
    spinnerStep = (spinnerStep + 1) % SPINNER_STEPS_PER_SECOND
  }
  const timeMs = spinnerFrameTimeMs()
  for (const [animation, entry] of activeSpinners) {
    if (animation.playState === 'idle' || !entry.target.isConnected) {
      unregisterSpinnerAnimation(animation)
      continue
    }
    animation.currentTime = timeMs
  }
}

function ensureSpinnerClockRunning(): void {
  if (stopSpinnerClock !== null || activeSpinners.size === 0) {
    return
  }
  stopSpinnerClock = installWindowVisibilityInterval({
    run: () => syncRegisteredSpinners(true),
    runOnVisible: () => syncRegisteredSpinners(false),
    intervalMs: SPINNER_TICK_INTERVAL_MS
  })
  if (activeSpinners.size === 0) {
    const stop = stopSpinnerClock
    stopSpinnerClock = null
    stop()
  }
}

function registerSpinnerAnimation(animation: Animation, target: Element): void {
  if (activeSpinners.has(animation) || animation.playState === 'idle' || !target.isConnected) {
    return
  }
  const remove = (): void => {
    unregisterSpinnerAnimation(animation)
  }
  const hasEventListeners =
    typeof animation.addEventListener === 'function' &&
    typeof animation.removeEventListener === 'function'
  if (hasEventListeners) {
    animation.addEventListener('cancel', remove)
    animation.addEventListener('finish', remove)
  }
  activeSpinners.set(animation, {
    target,
    cleanup: () => {
      if (hasEventListeners) {
        animation.removeEventListener('cancel', remove)
        animation.removeEventListener('finish', remove)
      }
    }
  })
  animation.pause()
  animation.currentTime = spinnerFrameTimeMs()
  ensureSpinnerClockRunning()
}

// Anchor Web Animations only on animationstart for phase sync without recurring JS. Mount-time queries force style recalculation (~24ms/200 mounts).
function findNamedAnimation(
  event: React.AnimationEvent<HTMLElement>,
  name: string
): { animation: Animation; target: Element } | undefined {
  if (event.animationName !== name) {
    return undefined
  }
  const el = event.target
  if (!(el instanceof Element) || typeof el.getAnimations !== 'function') {
    return undefined
  }
  const animation = el
    .getAnimations()
    .find((candidate) => 'animationName' in candidate && candidate.animationName === name)
  return animation === undefined ? undefined : { animation, target: el }
}

function anchorToDocumentClock(event: React.AnimationEvent<HTMLElement>, name: string): void {
  const found = findNamedAnimation(event, name)
  if (found !== undefined) {
    found.animation.startTime = 0
  }
}

export function handleSpinnerAnimationStart(event: React.AnimationEvent<HTMLElement>): void {
  const found = findNamedAnimation(event, SPINNER_ANIMATION_NAME)
  if (found !== undefined) {
    registerSpinnerAnimation(found.animation, found.target)
  }
}

export function handleShimmerAnimationStart(event: React.AnimationEvent<HTMLElement>): void {
  anchorToDocumentClock(event, SHIMMER_ANIMATION_NAME)
}

// Handled on the grid: the first (undelayed) cell's start anchors all nine at once, so a later cell
// never snaps to the shared phase when its own delayed start fires.
export function handleDotWaveAnimationStart(event: React.AnimationEvent<HTMLElement>): void {
  const grid = event.currentTarget
  if (event.animationName !== DOT_WAVE_ANIMATION_NAME || typeof grid.getAnimations !== 'function') {
    return
  }
  for (const animation of grid.getAnimations({ subtree: true })) {
    if (
      'animationName' in animation &&
      animation.animationName === DOT_WAVE_ANIMATION_NAME &&
      animation.startTime !== 0
    ) {
      animation.startTime = 0
    }
  }
}

/** Reset module clock state for tests. */
export function resetSpinnerAnimationClockForTests(): void {
  for (const animation of activeSpinners.keys()) {
    unregisterSpinnerAnimation(animation)
  }
  spinnerStep = 0
}
