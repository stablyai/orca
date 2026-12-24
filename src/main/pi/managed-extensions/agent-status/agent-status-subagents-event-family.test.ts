import { afterEach, expect, it, vi } from 'vitest'
import { createAgentStatusExtensionHarness } from './agent-status-extension-test-harness'
import { agentEndCount, endTurn, posts } from './agent-status-subagent-event-fixtures'

afterEach(() => {
  vi.useRealTimers()
})

// The `subagents:*` event family carries id, type and description, with no `subagent:async-*` events.
it('shows a `subagents:*` child as a roster row and holds the turn until it finishes', async () => {
  vi.useFakeTimers()
  const harness = createAgentStatusExtensionHarness({ kind: 'pi' })
  await harness.callHook('agent_start')
  harness.emitPiEvent('subagents:started', {
    id: 'tw-1',
    type: 'Implementer',
    description: 'Fix the bug'
  })
  await vi.advanceTimersByTimeAsync(0)
  await endTurn(harness)

  const rows = posts(harness).flatMap((post) => post.subagents ?? [])
  expect(rows.at(-1)).toMatchObject({ id: 'tw-1', agentType: 'Implementer', state: 'working' })
  expect(agentEndCount(harness)).toBe(0)

  harness.emitPiEvent('subagents:completed', {
    id: 'tw-1',
    type: 'Implementer',
    status: 'completed'
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(agentEndCount(harness)).toBe(1)
})

it('releases the hold when a `subagents:*` child fails', async () => {
  vi.useFakeTimers()
  const harness = createAgentStatusExtensionHarness({ kind: 'pi' })
  await harness.callHook('agent_start')
  harness.emitPiEvent('subagents:started', { id: 'tw-2', type: 'Explore', description: 'Look' })
  await endTurn(harness)
  expect(agentEndCount(harness)).toBe(0)

  harness.emitPiEvent('subagents:failed', { id: 'tw-2', type: 'Explore', status: 'error' })
  await vi.advanceTimersByTimeAsync(0)
  expect(agentEndCount(harness)).toBe(1)
})

// The add-on runs these children inside Pi and stops them on every session shutdown.
it.each(['reload', 'resume'] as const)(
  'does not bring a stopped `subagents:*` child back after %s',
  async (reason) => {
    vi.useFakeTimers()
    const harness = createAgentStatusExtensionHarness({ kind: 'pi' })
    const session = (file: string) => ({
      sessionManager: { getSessionId: () => file, getSessionFile: () => file }
    })
    await harness.callHook('session_start', { reason: 'startup' }, session('a'))
    await harness.callHook('agent_start')
    harness.emitPiEvent('subagents:started', { id: 'tw-3', type: 'Explore', description: 'Look' })
    await endTurn(harness)
    expect(agentEndCount(harness)).toBe(0)

    if (reason === 'reload') {
      await harness.reloadPi()
    } else {
      await harness.replacePiSession('new')
      await harness.callHook('session_start', { reason: 'new' }, session('b'))
      await harness.replacePiSession('resume', 'a')
    }
    await harness.callHook('session_start', { reason }, session('a'))
    await vi.advanceTimersByTimeAsync(0)

    expect(harness.rosterSizes()).toEqual([0, 0, 0])
    expect(agentEndCount(harness)).toBe(1)
    expect(posts(harness).at(-1)?.hook_event_name).toBe(
      reason === 'reload' ? 'agent_end' : 'session_start'
    )
  }
)
