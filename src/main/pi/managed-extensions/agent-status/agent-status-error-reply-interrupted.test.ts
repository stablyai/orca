import { expect, it, vi } from 'vitest'
import { createAgentStatusExtensionHarness } from './agent-status-extension-test-harness'
import { postedHookNames, posts } from './agent-status-subagent-event-fixtures'

const idle = { isIdle: () => true }

// #69392: a provider error with no assistant text must still announce an interrupted turn.
it('posts interrupted for a pi turn that ended on a non-abort provider error', async () => {
  const harness = createAgentStatusExtensionHarness({ kind: 'pi' })
  await harness.callHook('agent_start')
  await harness.callHook('message_end', {
    message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'secret reasoning' }] }
  })
  await harness.callHook(
    'agent_end',
    {
      messages: [
        {
          role: 'assistant',
          stopReason: 'error',
          errorMessage: 'Provider policy refusal',
          content: [{ type: 'toolCall', name: 'read', arguments: {} }]
        }
      ]
    },
    idle
  )
  await harness.callHook('agent_settled', undefined, idle)
  await vi.waitFor(() =>
    expect(posts(harness).some((post) => post.hook_event_name === 'agent_end')).toBe(true)
  )

  const ends = posts(harness).filter((post) => post.hook_event_name === 'agent_end')
  expect(ends).toHaveLength(1)
  expect(ends[0]).toMatchObject({ interrupted: true })
  expect(ends[0]).not.toHaveProperty('turn_completed_at')
  expect(posts(harness).filter((post) => post.hook_event_name === 'message_end')).toHaveLength(0)
  const wire = JSON.stringify(harness.fetchMock.mock.calls)
  expect(wire).not.toContain('Provider policy refusal')
  expect(wire).not.toContain('secret reasoning')
})

it('clears a prior error so a fresh turn posts no stale interrupted flag', async () => {
  const harness = createAgentStatusExtensionHarness({ kind: 'pi' })
  await harness.callHook('agent_start')
  await harness.callHook(
    'agent_end',
    {
      messages: [
        { role: 'assistant', stopReason: 'error', errorMessage: 'Provider policy refusal' }
      ]
    },
    idle
  )
  await harness.callHook('agent_settled', undefined, idle)

  await harness.callHook('session_start', { reason: 'new' })
  await harness.callHook('agent_start')
  await harness.callHook('agent_end', {}, idle)
  await harness.callHook('agent_settled', undefined, idle)
  await vi.waitFor(() =>
    expect(posts(harness).filter((post) => post.hook_event_name === 'agent_end')).toHaveLength(2)
  )

  const ends = posts(harness).filter((post) => post.hook_event_name === 'agent_end')
  expect(ends).toHaveLength(2)
  expect(ends[0]).toMatchObject({ interrupted: true })
  expect(ends[1]).not.toHaveProperty('interrupted')
})

it('keeps announcing completed and aborted turns unchanged', async () => {
  const harness = createAgentStatusExtensionHarness({ kind: 'pi' })
  const endsSoFar = (): Record<string, unknown>[] =>
    posts(harness).filter((post) => post.hook_event_name === 'agent_end')

  await harness.callHook('agent_start')
  await harness.callHook('message_end', {
    message: { role: 'assistant', content: [{ type: 'text', text: 'done reply' }] }
  })
  await harness.callHook(
    'agent_end',
    {
      messages: [
        { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'done reply' }] }
      ]
    },
    idle
  )
  await harness.callHook('agent_settled', undefined, idle)
  await vi.waitFor(() => expect(endsSoFar()).toHaveLength(1))
  expect(endsSoFar()[0]).toMatchObject({ turn_completed_at: expect.any(Number) })
  expect(endsSoFar()[0]).not.toHaveProperty('interrupted')

  await harness.callHook('agent_start')
  await harness.callHook(
    'agent_end',
    {
      messages: [{ role: 'assistant', stopReason: 'length' }]
    },
    idle
  )
  await harness.callHook('agent_settled', undefined, idle)
  await vi.waitFor(() => expect(endsSoFar()).toHaveLength(2))
  expect(endsSoFar()[1]).toMatchObject({ turn_completed_at: expect.any(Number) })
  expect(endsSoFar()[1]).not.toHaveProperty('interrupted')

  await harness.callHook('agent_start')
  await harness.callHook(
    'agent_end',
    {
      messages: [{ role: 'assistant', stopReason: 'aborted' }]
    },
    idle
  )
  await harness.callHook('agent_settled', undefined, idle)
  await vi.waitFor(() => expect(endsSoFar()).toHaveLength(3))
  expect(endsSoFar()[2]).toMatchObject({ interrupted: true })

  await harness.callHook('agent_start')
  await harness.callHook(
    'agent_end',
    {
      messages: [
        { role: 'assistant', stopReason: 'error', errorMessage: 'Request aborted by user' }
      ]
    },
    idle
  )
  await harness.callHook('agent_settled', undefined, idle)
  await vi.waitFor(() => expect(endsSoFar()).toHaveLength(4))
  expect(endsSoFar()[3]).toMatchObject({ interrupted: true })

  const ends = posts(harness).filter((post) => post.hook_event_name === 'agent_end')
  expect(ends).toHaveLength(4)
  expect(posts(harness).filter((post) => post.hook_event_name === 'message_end')).toHaveLength(1)
  expect(postedHookNames(harness).at(-1)).toBe('agent_end')
})
