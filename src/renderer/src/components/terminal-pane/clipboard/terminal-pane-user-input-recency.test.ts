import { describe, expect, it } from 'vitest'
import {
  createTerminalPaneUserInputRecency,
  TERMINAL_USER_INPUT_RECENCY_MS
} from './terminal-pane-user-input-recency'

function tracker() {
  const clock = { now: 10_000 }
  return { clock, recency: createTerminalPaneUserInputRecency(() => clock.now) }
}

describe('terminal pane user input recency', () => {
  it('is not recent before any input, and is recent only inside the window after input', () => {
    const { clock, recency } = tracker()
    expect(recency.isRecent()).toBe(false)
    recency.input()
    clock.now += TERMINAL_USER_INPUT_RECENCY_MS
    expect(recency.isRecent()).toBe(true)
    clock.now += 1
    expect(recency.isRecent()).toBe(false)
  })

  it('counts a release anywhere only for a pointer that went down in this pane', () => {
    const { clock, recency } = tracker()
    recency.pointerDown(1)
    clock.now += 10 * TERMINAL_USER_INPUT_RECENCY_MS
    recency.pointerUp(2)
    expect(recency.isRecent()).toBe(false)
    recency.pointerUp(1)
    expect(recency.isRecent()).toBe(true)
  })

  it('forgets a held pointer on cancel or window blur', () => {
    const { clock, recency } = tracker()
    recency.pointerDown(1)
    recency.pointerDown(2)
    recency.pointerCancel(1)
    recency.reset()
    clock.now += 10 * TERMINAL_USER_INPUT_RECENCY_MS
    recency.pointerUp(1)
    recency.pointerUp(2)
    expect(recency.isRecent()).toBe(false)
  })
})
