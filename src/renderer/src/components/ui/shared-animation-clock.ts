import type React from 'react'

// Shared keyframes for every stepped spinner (main.css); one clock keeps their steps on the same frames.
const SPINNER_ANIMATION_NAME = 'agent-spinner-rotate'
// The braille loader's frame grid (main.css); it steps on every spinner frame.
const BRAILLE_SPINNER_ANIMATION_NAME = 'agent-working-braille-step'
// Working badge dots (main.css); stepped on the same clock so they land on the rings' frames.
const PULSE_ANIMATION_NAME = 'agent-working-pulse'
// The stale-review shimmer (text-shimmer.css); unanchored rows each repaint on their own frames.
const SHIMMER_ANIMATION_NAME = 'tw-shimmer'
// The live chat label's band and words (text-shimmer.css); the words stand still only on one start time.
const LIVE_SWEEP_ANIMATION_NAME = 'live-sweep'
// The worker chip's dot grid (main.css); every chip's wave lands on the same beat.
const DOT_WAVE_ANIMATION_NAME = 'worker-dock-dot-wave'

const SHARED_CLOCK_ANIMATION_NAMES = new Set([
  SPINNER_ANIMATION_NAME,
  BRAILLE_SPINNER_ANIMATION_NAME,
  PULSE_ANIMATION_NAME,
  SHIMMER_ANIMATION_NAME,
  LIVE_SWEEP_ANIMATION_NAME,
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

// Read playing animations together before changing any start times, which invalidate styles.
const pendingByDocument = new WeakMap<Document, { started: Set<Animation>; names: Set<string> }>()

function flushDocumentAnimations(doc: Document): void {
  const batch = pendingByDocument.get(doc)
  if (!batch) {
    return
  }
  pendingByDocument.delete(doc)
  if (batch.names.size > 0 && typeof doc.getAnimations === 'function') {
    for (const animation of doc.getAnimations()) {
      if (
        'animationName' in animation &&
        typeof animation.animationName === 'string' &&
        batch.names.has(animation.animationName)
      ) {
        batch.started.add(animation)
      }
    }
  }
  const toAnchor = Array.from(batch.started).filter(
    (animation) => animation.playState === 'running' && animation.startTime !== 0
  )
  for (const animation of toAnchor) {
    animation.startTime = 0
  }
}

function scheduleDocumentAnchor(doc: Document, name: string, started: Animation | null): void {
  const existing = pendingByDocument.get(doc)
  const batch = existing ?? { started: new Set<Animation>(), names: new Set<string>() }
  if (started) {
    batch.started.add(started)
  } else {
    batch.names.add(name)
  }
  if (existing) {
    return
  }
  pendingByDocument.set(doc, batch)
  const schedule = doc.defaultView?.requestAnimationFrame
  if (typeof schedule === 'function') {
    schedule(() => flushDocumentAnimations(doc))
  } else {
    queueMicrotask(() => flushDocumentAnimations(doc))
  }
}

// Chromium exposes the exact animation. Even element.getAnimations() walks all running animations.
function startedAnimation(event: React.AnimationEvent<HTMLElement>): Animation | null {
  const native = event.nativeEvent
  return 'animation' in native && native.animation instanceof Animation ? native.animation : null
}

function anchorToDocumentClock(event: React.AnimationEvent<HTMLElement>, name: string): void {
  if (event.animationName !== name) {
    return
  }
  const grid = name === DOT_WAVE_ANIMATION_NAME
  const el = grid ? event.currentTarget : event.target
  if (!(el instanceof Element)) {
    return
  }
  const doc = el.ownerDocument
  if (typeof doc.getAnimations === 'function') {
    // Shimmer also covers unhandled elements. Dot grids need their delayed cells in the same batch.
    const group = grid || name === SHIMMER_ANIMATION_NAME
    scheduleDocumentAnchor(doc, name, group ? null : startedAnimation(event))
    return
  }
  // Fallback for test stubs that only mock element.getAnimations().
  if (typeof el.getAnimations !== 'function') {
    return
  }
  for (const animation of el.getAnimations({ subtree: grid })) {
    if (
      'animationName' in animation &&
      animation.animationName === name &&
      animation.startTime !== 0
    ) {
      animation.startTime = 0
    }
  }
}

export function handleSpinnerAnimationStart(event: React.AnimationEvent<HTMLElement>): void {
  anchorToDocumentClock(event, SPINNER_ANIMATION_NAME)
}

export function handleBrailleSpinnerAnimationStart(event: React.AnimationEvent<HTMLElement>): void {
  anchorToDocumentClock(event, BRAILLE_SPINNER_ANIMATION_NAME)
}

export function handlePulseAnimationStart(event: React.AnimationEvent<HTMLElement>): void {
  anchorToDocumentClock(event, PULSE_ANIMATION_NAME)
}

export function handleShimmerAnimationStart(event: React.AnimationEvent<HTMLElement>): void {
  anchorToDocumentClock(event, SHIMMER_ANIMATION_NAME)
}

export function handleLiveSweepAnimationStart(event: React.AnimationEvent<HTMLElement>): void {
  anchorToDocumentClock(event, LIVE_SWEEP_ANIMATION_NAME)
}

// The first cell anchors the whole grid before the delayed cells start.
export function handleDotWaveAnimationStart(event: React.AnimationEvent<HTMLElement>): void {
  if (event.target === event.currentTarget.firstElementChild) {
    anchorToDocumentClock(event, DOT_WAVE_ANIMATION_NAME)
  }
}
