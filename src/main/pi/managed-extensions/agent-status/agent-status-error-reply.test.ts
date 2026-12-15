import { expect, it, vi } from 'vitest'

import { createAgentStatusExtensionHarness } from './agent-status-extension-test-harness'
import { posts } from './agent-status-subagent-event-fixtures'

it('reports non-abort Pi errors as interrupted without exposing reply content', async () => {
  const harness = createAgentStatusExtensionHarness({ kind: 'pi' })
  await harness.callHook('agent_start')
  await harness.callHook(
    'agent_end',
    {
      messages: [
        {
          role: 'assistant',
          stopReason: 'error',
          errorMessage: 'Provider policy refusal',
          content: [
            { type: 'thinking', thinking: 'private reasoning' },
            { type: 'toolCall', name: 'bash', arguments: { command: 'echo test' } }
          ]
        }
      ]
    },
    { isIdle: () => true }
  )

  await vi.waitFor(() => {
    expect(posts(harness).at(-1)).toMatchObject({
      hook_event_name: 'agent_end',
      interrupted: true
    })
  })
  expect(posts(harness).at(-1)).not.toHaveProperty('errorMessage')
  expect(posts(harness).at(-1)).not.toHaveProperty('thinking')
  expect(posts(harness).at(-1)).not.toHaveProperty('toolCall')
})
