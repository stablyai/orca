// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createModalBlurAnimationPause } from './modal-blur-animation-pause'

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
  cancelListeners: Set<() => void>
  addEventListener: (
    type: string,
    listener: () => void,
    options?: { once?: boolean; signal?: AbortSignal }
  ) => void
  fireCancel: () => void
}

function createStubAnimation(options: {
  target: Element
  iterations: number
  playState?: AnimationPlayState
  animationName?: string
  pseudoElement?: string | null
}): StubAnimation {
  const cancelListeners = new Set<() => void>()
  const animation: StubAnimation = {
    ...(options.animationName !== undefined ? { animationName: options.animationName } : {}),
    playState: options.playState ?? 'running',
    startTime: 0,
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
    },
    cancelListeners,
    addEventListener: (type, listener, listenerOptions) => {
      if (type !== 'cancel' || listenerOptions?.signal?.aborted) {
        return
      }
      cancelListeners.add(listener)
      listenerOptions?.signal?.addEventListener(
        'abort',
        () => {
          cancelListeners.delete(listener)
        },
        { once: true }
      )
    },
    fireCancel: () => {
      animation.playState = 'idle'
      for (const listener of [...cancelListeners]) {
        cancelListeners.delete(listener)
        listener()
      }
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
  it('pauses only running infinite animations inside blurred regions and restores only controller-owned animations', () => {
    vi.useFakeTimers()

    const appLayout = document.createElement('div')
    appLayout.className = 'app-layout'
    const bgInfiniteEl = document.createElement('span')
    const bgFiniteEl = document.createElement('span')
    const bgPrePausedEl = document.createElement('span')
    const bgLatePseudoEl = document.createElement('div')
    appLayout.append(bgInfiniteEl, bgFiniteEl, bgPrePausedEl)
    document.body.appendChild(appLayout)

    const bgInfinite = createStubAnimation({
      target: bgInfiniteEl,
      iterations: Infinity,
      animationName: 'agent-spinner-rotate'
    })
    const bgFinite = createStubAnimation({
      target: bgFiniteEl,
      iterations: 1,
      animationName: 'fade-in'
    })
    const bgPrePaused = createStubAnimation({
      target: bgPrePausedEl,
      iterations: Infinity,
      playState: 'paused',
      animationName: 'custom-paused'
    })
    const allAnimations = [bgInfinite, bgFinite, bgPrePaused]
    installGetAnimations(document, allAnimations)

    const controller = createModalBlurAnimationPause(document)

    // Dialog 1 blurs .app-layout while keeping Dialog 1 foreground animations running.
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
    vi.runAllTimers()

    expect(bgInfinite.playState).toBe('paused')
    expect(bgFinite.playState).toBe('running')
    expect(bgPrePaused.playState).toBe('paused')
    expect(d1Spinner.playState).toBe('running')

    // Late-started ::before pseudo-element animation inside a blurred region pauses via animationstart.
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

    // Stacked Dialog 2 covers Dialog 1 while keeping Dialog 2 running.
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
    vi.runAllTimers()

    expect(d1Spinner.playState).toBe('paused')
    expect(d2Spinner.playState).toBe('running')

    // Closing Dialog 2 restores Dialog 1; enabling reduce-effects restores .app-layout without unpausing pre-paused loops.
    ov2.dataset.state = 'closed'
    controller.sync()
    vi.runAllTimers()
    expect(d1Spinner.playState).toBe('running')

    // Cancelled animations drop their cancel listener and ownership immediately; unblur cleans up remaining listeners.
    latePseudo.fireCancel()
    expect(latePseudo.cancelListeners.size).toBe(0)

    document.documentElement.setAttribute('data-reduce-effects', '')
    controller.sync()
    vi.runAllTimers()
    expect(bgInfinite.playState).toBe('running')
    expect(bgInfinite.cancelListeners.size).toBe(0)
    expect(latePseudo.playState).toBe('idle')
    expect(bgPrePaused.playState).toBe('paused')

    controller.dispose()
  })
})
