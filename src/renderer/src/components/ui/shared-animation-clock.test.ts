// @vitest-environment happy-dom
import type React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  handleSpinnerAnimationStart,
  resetSpinnerAnimationClockForTests
} from './shared-animation-clock'

type FakeSpinnerAnimation = {
  animationName: string
  playState: AnimationPlayState
  currentTime: number | null
  pauseCount: number
  pause: () => void
  addEventListener: (type: string, listener: () => void) => void
  removeEventListener: (type: string, listener: () => void) => void
  dispatch: (type: string) => void
}

function mountSpinner(): { el: HTMLSpanElement; animation: FakeSpinnerAnimation } {
  const el = document.createElement('span')
  document.body.appendChild(el)
  const listeners = new Map<string, Set<() => void>>()
  const animation: FakeSpinnerAnimation = {
    animationName: 'agent-spinner-rotate',
    playState: 'running',
    currentTime: 0,
    pauseCount: 0,
    pause() {
      this.pauseCount++
      this.playState = 'paused'
    },
    addEventListener(type: string, listener: () => void) {
      let set = listeners.get(type)
      if (!set) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(listener)
    },
    removeEventListener(type: string, listener: () => void) {
      listeners.get(type)?.delete(listener)
    },
    dispatch(type: string) {
      for (const listener of listeners.get(type) ?? []) {
        listener()
      }
    }
  }
  Object.defineProperty(el, 'getAnimations', {
    value: () => [animation]
  })
  return { el, animation }
}

function fireSpinnerStart(el: HTMLElement): void {
  const eventStub = {
    animationName: 'agent-spinner-rotate',
    target: el
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test event provides only animationName and target read by handleSpinnerAnimationStart.
  handleSpinnerAnimationStart(eventStub as unknown as React.AnimationEvent<HTMLElement>)
}

afterEach(() => {
  resetSpinnerAnimationClockForTests()
  vi.useRealTimers()
  document.body.innerHTML = ''
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible'
  })
})

describe('shared-animation-clock spinners', () => {
  it('pauses spinner CSS animations and steps every active spinner together at 12 Hz', () => {
    vi.useFakeTimers()
    const first = mountSpinner()
    const second = mountSpinner()

    fireSpinnerStart(first.el)
    expect(first.animation.pauseCount).toBe(1)
    expect(first.animation.playState).toBe('paused')
    expect(first.animation.currentTime).toBe(1)

    vi.advanceTimersByTime(83)
    expect(first.animation.currentTime).toBeCloseTo(1000 / 12 + 1, 5)

    // Late-joining spinner snaps immediately to the shared phase.
    fireSpinnerStart(second.el)
    expect(second.animation.playState).toBe('paused')
    expect(second.animation.currentTime).toBe(first.animation.currentTime)

    vi.advanceTimersByTime(83)
    expect(first.animation.currentTime).toBeCloseTo((2 * 1000) / 12 + 1, 5)
    expect(second.animation.currentTime).toBe(first.animation.currentTime)

    // Cancelling all spinners stops the shared interval.
    first.animation.playState = 'idle'
    first.animation.dispatch('cancel')
    second.animation.playState = 'idle'
    second.animation.dispatch('cancel')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sweeps disconnected or idle animations and stops the timer when a cancel event is missed', () => {
    vi.useFakeTimers()
    const detached = mountSpinner()
    const idled = mountSpinner()

    fireSpinnerStart(detached.el)
    fireSpinnerStart(idled.el)
    expect(vi.getTimerCount()).toBe(1)

    // Missed cancel events: one disconnects from DOM, the other becomes idle without firing cancel.
    detached.el.remove()
    idled.animation.playState = 'idle'

    vi.advanceTimersByTime(83)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('pauses ticks while the document is hidden and resumes on visibilitychange', () => {
    vi.useFakeTimers()
    const spinner = mountSpinner()
    fireSpinnerStart(spinner.el)

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden'
    })
    document.dispatchEvent(new Event('visibilitychange'))
    const frozenTime = spinner.animation.currentTime
    expect(vi.getTimerCount()).toBe(0)

    vi.advanceTimersByTime(500)
    expect(spinner.animation.currentTime).toBe(frozenTime)

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible'
    })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(83)
    expect(spinner.animation.currentTime).not.toBe(frozenTime)
  })
})
