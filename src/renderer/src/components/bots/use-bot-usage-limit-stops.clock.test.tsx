// @vitest-environment happy-dom
// Guards the stop clock: it runs only while a stop here is live, never for a cut already past its end.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { useNow } from '@/lib/window-activity/use-now'
import { useBotUsageLimitStops } from './use-bot-usage-limit-stops'

const feed = vi.hoisted(() => {
  const state: { snapshot: Map<string, AgentSessionStatusSummary>; owner: unknown } = {
    snapshot: new Map(),
    owner: null
  }
  return state
})

vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', () => ({
  getStructuredAgentSessionStatusFeed: () => feed.owner
}))

const NOW = 1_800_000_000_000
const MINUTE = 60_000
const HOME = 'home'
const workspaces = [HOME]

function cutEnding(resetsAt: number): AgentSessionStatusSummary {
  return {
    sessionId: 'stopped',
    workspaceId: HOME,
    agent: 'claude',
    status: null,
    latestPrompt: '',
    updatedAt: NOW,
    message: '',
    usageLimitContinue: { turnItemId: 't', resetsAt, state: 'off' }
  }
}

function Reader() {
  return <span>{useBotUsageLimitStops({ hostId: 'local' }, workspaces).length}</span>
}

/** The minute clock's last time, read without running it: it moves only while a reader keeps it on. */
function ClockTime() {
  return <i>{useNow(MINUTE, false)}</i>
}

function clockTime(): number {
  const probe = render(<ClockTime />)
  const time = Number(probe.container.textContent)
  probe.unmount()
  return time
}

function mount(summary: AgentSessionStatusSummary) {
  // Each case its own feed, so no index carries over.
  feed.snapshot = new Map([[summary.sessionId, summary]])
  feed.owner = {
    activate: () => () => {},
    getSnapshot: () => feed.snapshot,
    subscribe: () => () => {}
  }
  return render(<Reader />)
}

/** A minute at a time, so each tick's render lands before the next tick. */
function waitMinutes(minutes: number): void {
  for (let minute = 0; minute < minutes; minute++) {
    act(() => {
      vi.advanceTimersByTime(MINUTE)
    })
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})

afterEach(() => {
  // Unmounted even after a failure, so no clock subscription carries into the next case.
  cleanup()
  vi.useRealTimers()
})

it('keeps the clock still for a cut whose reset has passed', () => {
  const view = mount(cutEnding(NOW - MINUTE))
  waitMinutes(3)
  expect(view.container.textContent).toBe('0')
  expect(clockTime()).toBe(NOW)
})

it('retires a live stop when it ends, and the clock stays still after', () => {
  const view = mount(cutEnding(NOW + 2 * MINUTE))
  expect(view.container.textContent).toBe('1')
  waitMinutes(3)
  expect(view.container.textContent).toBe('0')
  // It ticked until the stop ended at two minutes, then stopped.
  expect(clockTime()).toBe(NOW + 2 * MINUTE)
  waitMinutes(3)
  expect(clockTime()).toBe(NOW + 2 * MINUTE)
})
