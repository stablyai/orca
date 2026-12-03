import { afterEach, expect, it, vi } from 'vitest'

import { createAgentStatusExtensionHarness } from './agent-status-extension-test-harness'
import {
  endTurn,
  idle,
  posts,
  postedHookNames,
  startChild
} from './agent-status-subagent-event-fixtures'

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

// Children still own the run: a restatement would announce a completion the lead never made.
it('posts nothing on a /reload while children hold the pane', async () => {
  vi.useFakeTimers()
  const harness = createAgentStatusExtensionHarness({ kind: 'pi' })
  await harness.callHook('agent_start')
  startChild(harness, 'child-1')
  await harness.callHook('agent_end', {}, idle)
  await harness.callHook('agent_settled', undefined, idle)
  await vi.advanceTimersByTimeAsync(0)
  const before = posts(harness).length

  await harness.reloadPi()
  await harness.callHook('session_start', { reason: 'reload' })
  await vi.advanceTimersByTimeAsync(0)

  expect(postedHookNames(harness).slice(before)).toEqual([])
})

// #45906 review finding 1: resetPostQueue promotes the undelivered real completion to final; the
// silent restatement must not queue behind it and become the pane's last row.
it('posts nothing on a /reload while the real completion is still queued undelivered', async () => {
  vi.useFakeTimers()
  let settleStuckPost: (() => void) | undefined
  const harness = createAgentStatusExtensionHarness({
    kind: 'pi',
    // The real completion hangs unacknowledged; everything else is acknowledged normally.
    fetchImpl: async (_url: unknown, init?: { body?: unknown }) => {
      const body: { payload?: { hook_event_name?: string; session_boundary?: boolean } } =
        JSON.parse(String(init?.body))
      const payload = body.payload ?? {}
      if (payload.hook_event_name === 'agent_end' && payload.session_boundary !== true) {
        return new Promise((resolve) => {
          settleStuckPost = () => resolve({ ok: true })
        })
      }
      return { ok: true }
    }
  })
  const ctx = {
    ...idle,
    sessionManager: {
      getSessionId: () => 'session-1',
      getSessionFile: () => '/tmp/session-1.jsonl'
    }
  }
  await harness.callHook('session_start', { reason: 'new' }, ctx)
  await harness.callHook('agent_start', undefined, ctx)
  await harness.callHook('agent_end', {}, ctx)
  await harness.callHook('agent_settled', undefined, ctx)
  await vi.advanceTimersByTimeAsync(0)
  expect(
    posts(harness).some(
      (post) => post.hook_event_name === 'agent_end' && post.session_boundary !== true
    )
  ).toBe(true)

  await harness.reloadPi()
  await harness.callHook('session_start', { reason: 'reload' }, ctx)
  await vi.advanceTimersByTimeAsync(0)
  // Release the hung completion so the final queue behind it can drain.
  settleStuckPost?.()
  await vi.advanceTimersByTimeAsync(0)

  expect(posts(harness).some((post) => post.session_boundary === true)).toBe(false)
})

// #45906 review finding 3: while the idle recheck has not confirmed the turn's end, the real
// completion may still post; the restatement must not preempt it.
it('posts nothing on a /reload while the idle recheck is pending', async () => {
  vi.useFakeTimers()
  const harness = createAgentStatusExtensionHarness({ kind: 'pi' })
  await harness.callHook('agent_start')
  await harness.callHook('agent_end', {}, { isIdle: () => false })
  const before = posts(harness).length

  await harness.callHook('session_start', { reason: 'reload' })
  await vi.advanceTimersByTimeAsync(0)

  expect(postedHookNames(harness).slice(before)).toEqual([])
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
