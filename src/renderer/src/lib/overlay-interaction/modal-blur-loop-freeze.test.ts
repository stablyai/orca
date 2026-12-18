// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createModalBlurLoopFreeze } from './modal-blur-loop-freeze'

afterEach(() => {
  vi.useRealTimers()
})

it('only restores live loops after hide and restore recreate spinners under one modal', () => {
  vi.useFakeTimers()
  const doc = document.implementation.createHTMLDocument()
  const layout = doc.createElement('div')
  layout.className = 'app-layout'
  doc.body.append(layout)
  doc.getAnimations = () => Array.from(layout.children).flatMap((el) => el.getAnimations())
  const startLoop = (): Animation => {
    const spinner = doc.createElement('span')
    layout.append(spinner)
    const loop = spinner.animate([], { duration: 1000, iterations: Infinity })
    loop.playbackRate = 2
    spinner.dispatchEvent(new Event('animationstart', { bubbles: true }))
    return loop
  }

  const freeze = createModalBlurLoopFreeze(doc)
  let live = startLoop()
  freeze.sync(true)
  vi.runOnlyPendingTimers()
  const canceled: Animation[] = []
  for (let i = 0; i < 2; i++) {
    expect(live.playbackRate).toBe(0)
    canceled.push(live)
    void live.finished.catch(() => {})
    live.cancel()
    layout.replaceChildren()
    live = startLoop()
    vi.advanceTimersToNextFrame()
  }
  expect(live.playbackRate).toBe(0)

  freeze.sync(false)
  expect(live.playbackRate).toBe(2)
  expect(canceled.map((loop) => loop.playbackRate)).toEqual([0, 0])
})
