import { describe, expect, it } from 'vitest'
import {
  installTerminalPaneUserInputRecency,
  TERMINAL_USER_INPUT_RECENCY_MS
} from './terminal-pane-user-input-recency'

// Synthetic DOM events are never trusted, so a test event carries its own trust marker.
class TestInputEvent extends Event {
  readonly trusted: boolean
  readonly pointerId: number
  constructor(type: string, init: { pointerId?: number; trusted?: boolean } = {}) {
    super(type)
    this.trusted = init.trusted ?? true
    this.pointerId = init.pointerId ?? 0
  }
}

// Real DOM event targets and a fake clock.
function pane() {
  const clock = { now: 10_000 }
  const view = new EventTarget()
  const container = Object.assign(new EventTarget(), { ownerDocument: { defaultView: view } })
  const recency = installTerminalPaneUserInputRecency(container, {
    now: () => clock.now,
    isTrusted: (event) => event instanceof TestInputEvent && event.trusted
  })
  const fire = (
    target: EventTarget,
    type: string,
    init: { pointerId?: number; trusted?: boolean } = {}
  ) => target.dispatchEvent(new TestInputEvent(type, init))
  return { clock, view, container, recency, fire }
}

describe('terminal pane user input recency', () => {
  it('counts trusted input inside the window only, and ignores untrusted input', () => {
    const { clock, container, recency, fire } = pane()
    fire(container, 'keydown', { trusted: false })
    expect(recency.isRecent()).toBe(false)
    fire(container, 'compositionend')
    clock.now += TERMINAL_USER_INPUT_RECENCY_MS
    expect(recency.isRecent()).toBe(true)
    clock.now += 1
    expect(recency.isRecent()).toBe(false)
  })

  it('counts a window-level release only for a pointer that went down in this pane', () => {
    const { clock, view, container, recency, fire } = pane()
    fire(container, 'pointerdown', { pointerId: 1 })
    clock.now += 10 * TERMINAL_USER_INPUT_RECENCY_MS
    fire(view, 'pointerup', { pointerId: 2 })
    expect(recency.isRecent()).toBe(false)
    fire(view, 'pointerup', { pointerId: 1 })
    expect(recency.isRecent()).toBe(true)
  })

  it('forgets held pointers on pointercancel and window blur', () => {
    const { clock, view, container, recency, fire } = pane()
    fire(container, 'pointerdown', { pointerId: 1 })
    fire(container, 'pointerdown', { pointerId: 2 })
    fire(view, 'pointercancel', { pointerId: 1 })
    fire(view, 'blur')
    clock.now += 10 * TERMINAL_USER_INPUT_RECENCY_MS
    fire(view, 'pointerup', { pointerId: 1 })
    fire(view, 'pointerup', { pointerId: 2 })
    expect(recency.isRecent()).toBe(false)
  })

  it('stops listening after dispose', () => {
    const { container, recency, fire } = pane()
    recency.dispose()
    fire(container, 'keydown')
    expect(recency.isRecent()).toBe(false)
  })
})
