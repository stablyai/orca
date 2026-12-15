import type React from 'react'

// Shared keyframes for every stepped spinner (main.css); one clock keeps their steps on the same frames.
const SPINNER_ANIMATION_NAME = 'agent-spinner-rotate'
// Working badge dots (main.css); stepped on the same clock so they land on the rings' frames.
const PULSE_ANIMATION_NAME = 'agent-working-pulse'
// The stale-review shimmer (text-shimmer.css); unanchored rows each repaint on their own frames.
const SHIMMER_ANIMATION_NAME = 'tw-shimmer'
// The worker chip's dot grid (main.css); every chip's wave lands on the same beat.
const DOT_WAVE_ANIMATION_NAME = 'worker-dock-dot-wave'

const SHARED_CLOCK_ANIMATION_NAMES = new Set([
  SPINNER_ANIMATION_NAME,
  PULSE_ANIMATION_NAME,
  SHIMMER_ANIMATION_NAME,
  DOT_WAVE_ANIMATION_NAME
])

/** True for a loop that steps on the document's shared clock (start time 0). */
export function isSharedClockAnimation(animation: Animation): boolean {
  return (
    'animationName' in animation &&
    typeof animation.animationName === 'string' &&
    SHARED_CLOCK_ANIMATION_NAMES.has(animation.animationName)
  )
}

// Batch animationstart events into one document.getAnimations() read + write pass per frame.
// Per-element el.getAnimations() + startTime=0 is O(N^2) and forces one style recalc per spinner.
const pendingNamesByDocument = new Map<Document, Set<string>>()

function flushDocumentAnimations(doc: Document): void {
  const names = pendingNamesByDocument.get(doc)
  if (!names || names.size === 0) {
    return
  }
  pendingNamesByDocument.delete(doc)
  if (typeof doc.getAnimations !== 'function') {
    return
  }
  const toAnchor: Animation[] = []
  for (const animation of doc.getAnimations()) {
    if (
      'animationName' in animation &&
      typeof animation.animationName === 'string' &&
      names.has(animation.animationName) &&
      animation.playState === 'running' &&
      animation.startTime !== 0
    ) {
      toAnchor.push(animation)
    }
  }
  for (const animation of toAnchor) {
    animation.startTime = 0
  }
}

function scheduleDocumentAnchor(doc: Document, name: string): void {
  let names = pendingNamesByDocument.get(doc)
  if (names) {
    names.add(name)
    return
  }
  names = new Set([name])
  pendingNamesByDocument.set(doc, names)
  const schedule = doc.defaultView?.requestAnimationFrame
  if (typeof schedule === 'function') {
    schedule(() => flushDocumentAnimations(doc))
  } else {
    queueMicrotask(() => flushDocumentAnimations(doc))
  }
}

function anchorToDocumentClock(event: React.AnimationEvent<HTMLElement>, name: string): void {
  if (event.animationName !== name) {
    return
  }
  const el = event.target
  if (!(el instanceof Element)) {
    return
  }
  const doc = el.ownerDocument
  if (typeof doc.getAnimations === 'function') {
    scheduleDocumentAnchor(doc, name)
    return
  }
  // Fallback for test stubs that only mock element.getAnimations().
  if (typeof el.getAnimations !== 'function') {
    return
  }
  const animation = el
    .getAnimations()
    .find((candidate) => 'animationName' in candidate && candidate.animationName === name)
  if (animation !== undefined && animation.startTime !== 0) {
    animation.startTime = 0
  }
}

export function handleSpinnerAnimationStart(event: React.AnimationEvent<HTMLElement>): void {
  anchorToDocumentClock(event, SPINNER_ANIMATION_NAME)
}

export function handlePulseAnimationStart(event: React.AnimationEvent<HTMLElement>): void {
  anchorToDocumentClock(event, PULSE_ANIMATION_NAME)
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
