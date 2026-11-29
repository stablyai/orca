// @vitest-environment happy-dom
// Guards the stop clock: it runs only while a stop here is live, never for a cut already past its end.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stop reads only these fields.
  return {
    sessionId: 'stopped',
    workspaceId: HOME,
    agent: 'claude',
    usageLimitContinue: { turnItemId: 't', resetsAt, state: 'off' }
  } as AgentSessionStatusSummary
}

function Reader() {
  return <span>{useBotUsageLimitStops({ hostId: 'local' }, workspaces).length}</span>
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

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})

afterEach(() => {
  // Unmounted even after a failure, so no clock subscription carries into the next case.
  cleanup()
  vi.useRealTimers()
})

it('starts no clock for a cut whose reset has passed', () => {
  const view = mount(cutEnding(NOW - MINUTE))
  expect(view.container.textContent).toBe('0')
  expect(vi.getTimerCount()).toBe(0)
})

it('runs the clock while a stop is live and stops it once the stop ends', () => {
  const view = mount(cutEnding(NOW + 2 * MINUTE))
  expect(view.container.textContent).toBe('1')
  expect(vi.getTimerCount()).toBeGreaterThan(0)
  act(() => {
    vi.advanceTimersByTime(3 * MINUTE)
  })
  expect(view.container.textContent).toBe('0')
  expect(vi.getTimerCount()).toBe(0)
})
