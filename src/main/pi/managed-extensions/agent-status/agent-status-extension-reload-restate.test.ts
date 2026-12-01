import { afterEach, expect, it, vi } from 'vitest'

import { createAgentStatusExtensionHarness } from './agent-status-extension-test-harness'
import { endTurn, posts, postedHookNames } from './agent-status-subagent-event-fixtures'

afterEach(() => {
  vi.useRealTimers()
})

// #45906: a reloaded pane kept no status to preserve, so it stayed invisible to `orca agent list` until its next turn.
it('restates an idle pane with a real session-boundary row after /reload', async () => {
  vi.useFakeTimers()
  const harness = createAgentStatusExtensionHarness({ kind: 'pi' })
  await harness.callHook('agent_start')
  await endTurn(harness)
  const before = posts(harness).length

  await harness.reloadPi()
  await harness.callHook('session_start', { reason: 'reload' })
  await vi.advanceTimersByTimeAsync(0)

  expect(postedHookNames(harness).slice(before)).toEqual(['agent_end'])
  const restated = posts(harness).at(-1)
  expect(restated?.session_boundary).toBe(true)
})

// A reload mid-turn must not settle the pane or announce a completion.
it('posts nothing on a /reload while a turn is in flight', async () => {
  vi.useFakeTimers()
  const harness = createAgentStatusExtensionHarness({ kind: 'pi' })
  await harness.callHook('agent_start')
  await vi.advanceTimersByTimeAsync(0)
  const before = posts(harness).length

  await harness.reloadPi()
  await harness.callHook('session_start', { reason: 'reload' })
  await vi.advanceTimersByTimeAsync(0)

  expect(postedHookNames(harness).slice(before)).toEqual([])
})

// The restatement must not also post the resume placeholder that would downgrade the row.
it('keeps skipping the placeholder session_start post on /reload', async () => {
  vi.useFakeTimers()
  const harness = createAgentStatusExtensionHarness({ kind: 'pi' })
  await harness.callHook('agent_start')
  await endTurn(harness)

  await harness.reloadPi()
  await harness.callHook('session_start', { reason: 'reload' })
  await vi.advanceTimersByTimeAsync(0)

  expect(postedHookNames(harness)).not.toContain('session_start')
})

// A normal launch still reports its resume identity instead of a boundary row.
it('still posts session_start for a non-reload registration', async () => {
  vi.useFakeTimers()
  const harness = createAgentStatusExtensionHarness({ kind: 'pi' })

  await harness.callHook(
    'session_start',
    { reason: 'new' },
    {
      sessionManager: { getSessionId: () => 'session-1' }
    }
  )
  await vi.advanceTimersByTimeAsync(0)

  expect(postedHookNames(harness)).toEqual(['session_start'])
})
