import { OPEN_MODAL_OVERLAY_SELECTOR } from './body-overlay-attributes'

// Past the 200ms dialog enter transition so modal open stays free and quick palette trips do no work.
const MODAL_BLUR_PAUSE_SETTLE_MS = 250

const COVERED_OVERLAY_CONTENT_SELECTOR =
  ":is([data-slot='dialog-content'], [data-slot='command-dialog-content'], [data-slot='sheet-content'], [data-onboarding-overlay])"

// Shared-clock animation names from shared-animation-clock.ts; re-anchoring on resume keeps steps aligned.
const SHARED_CLOCK_ANIMATION_NAMES = new Set([
  'agent-spinner-rotate',
  'agent-working-pulse',
  'tw-shimmer',
  'worker-dock-dot-wave'
])

type RegionState = {
  settleTimer: ReturnType<typeof setTimeout> | null
  resumeHandle: number | null
  pausedAnimations: Set<Animation>
  cancelController: AbortController | null
  onAnimationStart: ((event: Event) => void) | null
}

type KeyframeEffectLike = AnimationEffect & {
  target?: Element | null
}

function getTargetElement(animation: Animation): Element | null {
  const target = (animation.effect as KeyframeEffectLike | null)?.target
  return target instanceof Element ? target : null
}

function isInfiniteRunningAnimation(animation: Animation): boolean {
  return (
    animation.playState === 'running' &&
    animation.effect?.getComputedTiming().iterations === Infinity
  )
}

function isSharedClockAnimation(animation: Animation): boolean {
  return (
    'animationName' in animation &&
    typeof animation.animationName === 'string' &&
    SHARED_CLOCK_ANIMATION_NAMES.has(animation.animationName)
  )
}

function collectBlurredRegions(doc: Document): Set<Element> {
  const regions = new Set<Element>()
  if (doc.documentElement.hasAttribute('data-reduce-effects')) {
    return regions
  }
  const children = Array.from(doc.body.children)
  let lastOpenModalOverlayIndex = -1
  let hasOnboardingOverlay = false
  for (let index = 0; index < children.length; index++) {
    const child = children[index]
    if (child.matches(OPEN_MODAL_OVERLAY_SELECTOR)) {
      lastOpenModalOverlayIndex = index
    }
    if (child.hasAttribute('data-onboarding-overlay')) {
      hasOnboardingOverlay = true
    }
  }
  if (lastOpenModalOverlayIndex !== -1 || hasOnboardingOverlay) {
    const appLayout = doc.body.querySelector('.app-layout')
    if (appLayout) {
      regions.add(appLayout)
    }
  }
  for (let index = 0; index < lastOpenModalOverlayIndex; index++) {
    const child = children[index]
    if (child.matches(COVERED_OVERLAY_CONTENT_SELECTOR)) {
      regions.add(child)
    }
  }
  return regions
}

function pauseAnimation(animation: Animation, state: RegionState): void {
  if (!isInfiniteRunningAnimation(animation) || state.pausedAnimations.has(animation)) {
    return
  }
  animation.pause()
  state.pausedAnimations.add(animation)
  if (typeof animation.addEventListener === 'function') {
    state.cancelController ??= new AbortController()
    animation.addEventListener(
      'cancel',
      () => {
        state.pausedAnimations.delete(animation)
      },
      { once: true, signal: state.cancelController.signal }
    )
  }
}

function resumeAnimations(state: RegionState): void {
  state.cancelController?.abort()
  state.cancelController = null
  for (const animation of state.pausedAnimations) {
    const target = getTargetElement(animation)
    if (animation.playState === 'paused' && (target === null || target.isConnected)) {
      animation.play()
      if (isSharedClockAnimation(animation) && animation.startTime !== 0) {
        animation.startTime = 0
      }
    }
  }
  state.pausedAnimations.clear()
}

function detachListeners(container: Element, state: RegionState): void {
  if (state.settleTimer !== null) {
    clearTimeout(state.settleTimer)
    state.settleTimer = null
  }
  if (state.onAnimationStart !== null) {
    container.removeEventListener('animationstart', state.onAnimationStart)
    state.onAnimationStart = null
  }
}

/** Pauses infinite CSS and Web Animations inside idle blurred overlays via WAAPI (no CSS style recalc). */
export function createModalBlurAnimationPause(doc: Document): {
  sync: () => void
  dispose: () => void
} {
  const regions = new Map<Element, RegionState>()

  const cancelPendingResume = (state: RegionState): void => {
    if (state.resumeHandle !== null) {
      doc.defaultView?.cancelAnimationFrame(state.resumeHandle)
      state.resumeHandle = null
    }
  }

  const activatePause = (container: Element, state: RegionState): void => {
    state.settleTimer = null
    if (typeof doc.getAnimations === 'function') {
      // document.getAnimations() reads Blink's flat active-animation list in O(animations), not O(DOM).
      for (const animation of doc.getAnimations()) {
        const target = getTargetElement(animation)
        if (target !== null && container.contains(target)) {
          pauseAnimation(animation, state)
        }
      }
    }
    if (state.onAnimationStart === null) {
      state.onAnimationStart = (event: Event): void => {
        const target = event.target
        if (!(target instanceof Element) || typeof target.getAnimations !== 'function') {
          return
        }
        // { subtree: true } includes pseudo-elements (::before / ::after); filter back to this target.
        for (const animation of target.getAnimations({ subtree: true })) {
          if (getTargetElement(animation) === target) {
            pauseAnimation(animation, state)
          }
        }
      }
      container.addEventListener('animationstart', state.onAnimationStart)
    }
  }

  const scheduleBlurPause = (container: Element): void => {
    const existing = regions.get(container)
    if (existing) {
      if (existing.resumeHandle !== null) {
        // Re-blurred before the next-frame resume ran: keep already-paused animations paused.
        cancelPendingResume(existing)
        existing.settleTimer = setTimeout(
          () => activatePause(container, existing),
          MODAL_BLUR_PAUSE_SETTLE_MS
        )
      }
      return
    }
    const state: RegionState = {
      settleTimer: null,
      resumeHandle: null,
      pausedAnimations: new Set(),
      cancelController: null,
      onAnimationStart: null
    }
    state.settleTimer = setTimeout(
      () => activatePause(container, state),
      MODAL_BLUR_PAUSE_SETTLE_MS
    )
    regions.set(container, state)
  }

  const scheduleUnblurResume = (container: Element, state: RegionState): void => {
    detachListeners(container, state)
    if (state.pausedAnimations.size === 0) {
      cancelPendingResume(state)
      regions.delete(container)
      return
    }
    if (state.resumeHandle !== null) {
      return
    }
    const finish = (): void => {
      state.resumeHandle = null
      regions.delete(container)
      resumeAnimations(state)
    }
    const scheduleFrame = doc.defaultView?.requestAnimationFrame
    if (typeof scheduleFrame === 'function') {
      state.resumeHandle = scheduleFrame(finish)
    } else {
      finish()
    }
  }

  const sync = (): void => {
    const nextRegions = collectBlurredRegions(doc)
    for (const [container, state] of regions) {
      if (!nextRegions.has(container)) {
        scheduleUnblurResume(container, state)
      }
    }
    for (const container of nextRegions) {
      scheduleBlurPause(container)
    }
  }

  const dispose = (): void => {
    for (const [container, state] of regions) {
      detachListeners(container, state)
      cancelPendingResume(state)
      resumeAnimations(state)
    }
    regions.clear()
  }

  return { sync, dispose }
}
