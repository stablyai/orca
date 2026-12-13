// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createModalBlurAnimationPause,
  MODAL_BLUR_PAUSE_SETTLE_MS
} from './modal-blur-animation-pause'

type StubAnimation = {
  animationName?: string
  playState: AnimationPlayState
  startTime: number | null
  effect: {
    target: Element
    pseudoElement: string | null
    getComputedTiming: () => { iterations: number }
  }
  pause: () => void
  play: () => void
}

function createStubAnimation(options: {
  target: Element
  iterations: number
  playState?: AnimationPlayState
  animationName?: string
  pseudoElement?: string | null
  startTime?: number
}): StubAnimation {
  const animation: StubAnimation = {
    ...(options.animationName !== undefined ? { animationName: options.animationName } : {}),
    playState: options.playState ?? 'running',
    startTime: options.startTime ?? 0,
    effect: {
      target: options.target,
      pseudoElement: options.pseudoElement ?? null,
      getComputedTiming: () => ({ iterations: options.iterations })
    },
    pause: () => {
      animation.playState = 'paused'
    },
    play: () => {
      animation.playState = 'running'
      animation.startTime = 999
    }
  }
  return animation
}

function installGetAnimations(target: Document | Element, animations: StubAnimation[]): void {
  Object.defineProperty(target, 'getAnimations', {
    configurable: true,
    value: (options?: GetAnimationsOptions) => {
      if (target === document) {
        return animations
      }
      const element = target as Element
      return options?.subtree
        ? animations.filter((animation) => element.contains(animation.effect.target))
        : animations.filter(
            (animation) =>
              animation.effect.target === element && animation.effect.pseudoElement === null
          )
    }
  })
}

afterEach(() => {
  vi.useRealTimers()
  document.documentElement.removeAttribute('data-reduce-effects')
  document.body.innerHTML = ''
})

describe('createModalBlurAnimationPause', () => {
  it('defers pause past modal open, pauses only blurred infinite animations, re-anchors shared clock on resume, and skips quick toggles', () => {
    vi.useFakeTimers()

    const appLayout = document.createElement('div')
    appLayout.className = 'app-layout'
    const bgSpinnerEl = document.createElement('span')
    const bgFiniteEl = document.createElement('span')
    const bgAlreadyPausedEl = document.createElement('span')
    const bgLatePseudoEl = document.createElement('div')
    const bgWebAnimEl = document.createElement('div')
    appLayout.append(bgSpinnerEl, bgFiniteEl, bgAlreadyPausedEl, bgWebAnimEl)
    document.body.appendChild(appLayout)

    const bgSpinner = createStubAnimation({
      target: bgSpinnerEl,
      iterations: Infinity,
      animationName: 'agent-spinner-rotate'
    })
    const bgFinite = createStubAnimation({
      target: bgFiniteEl,
      iterations: 1,
      animationName: 'fade-in'
    })
    const bgAlreadyPaused = createStubAnimation({
      target: bgAlreadyPausedEl,
      iterations: Infinity,
      playState: 'paused',
      animationName: 'custom-paused'
    })
    const bgWebAnim = createStubAnimation({ target: bgWebAnimEl, iterations: Infinity })
    const allAnimations = [bgSpinner, bgFinite, bgAlreadyPaused, bgWebAnim]
    installGetAnimations(document, allAnimations)

    const controller = createModalBlurAnimationPause(document)
    controller.sync()

    // Quick open & close (< settle delay): zero animations paused.
    const quickOv = document.createElement('div')
    quickOv.dataset.slot = 'dialog-overlay'
    quickOv.dataset.state = 'open'
    document.body.appendChild(quickOv)
    controller.sync()
    expect(bgSpinner.playState).toBe('running')
    vi.advanceTimersByTime(MODAL_BLUR_PAUSE_SETTLE_MS - 50)
    expect(bgSpinner.playState).toBe('running')
    quickOv.remove()
    controller.sync()
    vi.advanceTimersByTime(MODAL_BLUR_PAUSE_SETTLE_MS)
    expect(bgSpinner.playState).toBe('running')

    // Idle modal open (> settle delay): blurred infinite animations pause; foreground stays live.
    const ov1 = document.createElement('div')
    ov1.dataset.slot = 'dialog-overlay'
    ov1.dataset.state = 'open'
    const d1 = document.createElement('div')
    d1.dataset.slot = 'dialog-content'
    d1.dataset.state = 'open'
    const d1SpinnerEl = document.createElement('span')
    d1.appendChild(d1SpinnerEl)
    const d1Spinner = createStubAnimation({
      target: d1SpinnerEl,
      iterations: Infinity,
      animationName: 'agent-spinner-rotate'
    })
    allAnimations.push(d1Spinner)
    document.body.append(ov1, d1)
    controller.sync()

    expect(bgSpinner.playState).toBe('running')
    vi.advanceTimersByTime(MODAL_BLUR_PAUSE_SETTLE_MS)
    expect(bgSpinner.playState).toBe('paused')
    expect(bgWebAnim.playState).toBe('paused')
    expect(bgFinite.playState).toBe('running')
    expect(bgAlreadyPaused.playState).toBe('paused')
    expect(d1Spinner.playState).toBe('running')

    // Late-started ::before pseudo-element animation pauses immediately via animationstart.
    appLayout.appendChild(bgLatePseudoEl)
    const latePseudo = createStubAnimation({
      target: bgLatePseudoEl,
      iterations: Infinity,
      animationName: 'browser-agent-glow-breathe',
      pseudoElement: '::before'
    })
    installGetAnimations(bgLatePseudoEl, [latePseudo])
    bgLatePseudoEl.dispatchEvent(new Event('animationstart', { bubbles: true }))
    expect(latePseudo.playState).toBe('paused')

    // Stack Dialog 2 over Dialog 1: Dialog 1 pauses after settle, Dialog 2 stays live.
    const ov2 = document.createElement('div')
    ov2.dataset.slot = 'dialog-overlay'
    ov2.dataset.state = 'open'
    const d2 = document.createElement('div')
    d2.dataset.slot = 'dialog-content'
    d2.dataset.state = 'open'
    const d2SpinnerEl = document.createElement('span')
    d2.appendChild(d2SpinnerEl)
    const d2Spinner = createStubAnimation({
      target: d2SpinnerEl,
      iterations: Infinity,
      animationName: 'agent-spinner-rotate'
    })
    allAnimations.push(d2Spinner)
    document.body.append(ov2, d2)
    controller.sync()
    vi.advanceTimersByTime(MODAL_BLUR_PAUSE_SETTLE_MS)
    expect(d1Spinner.playState).toBe('paused')
    expect(d2Spinner.playState).toBe('running')

    // Closing Dialog 2 resumes Dialog 1 on the next frame and re-anchors its shared clock.
    ov2.dataset.state = 'closed'
    controller.sync()
    expect(d1Spinner.playState).toBe('paused')
    vi.advanceTimersByTime(20)
    expect(d1Spinner.playState).toBe('running')
    expect(d1Spinner.startTime).toBe(0)

    // Enabling reduce-effects resumes .app-layout on the next frame without touching already-paused loops.
    document.documentElement.setAttribute('data-reduce-effects', '')
    controller.sync()
    vi.advanceTimersByTime(20)
    expect(bgSpinner.playState).toBe('running')
    expect(bgSpinner.startTime).toBe(0)
    expect(bgWebAnim.playState).toBe('running')
    expect(latePseudo.playState).toBe('running')
    expect(bgAlreadyPaused.playState).toBe('paused')

    controller.dispose()
  })
})
