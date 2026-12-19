import { expect, it } from 'vitest'
import { isContinuationAgentPickable } from './agent-session-continuation-selection'
import type { NewTabAgentMenuRow } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'

it('picks a chat-only DSH by its ready chat row even when inventory did not offer it', () => {
  const rows: NewTabAgentMenuRow[] = [
    { kind: 'chat', agent: 'dsh' },
    { kind: 'cli', agent: 'pi' },
    { kind: 'chat-unavailable', agent: 'grok', reason: 'too-old' },
    { kind: 'chat', agent: 'cline', setup: true }
  ]
  expect(isContinuationAgentPickable('dsh', ['pi'], rows)).toBe(true)
  expect(isContinuationAgentPickable('pi', ['pi'], rows)).toBe(true)
  expect(isContinuationAgentPickable('grok', ['grok'], rows)).toBe(false)
  expect(isContinuationAgentPickable('cline', [], rows)).toBe(false)
  // A setup-only chat stays unpickable even when inventory offered the agent.
  expect(isContinuationAgentPickable('cline', ['cline'], rows)).toBe(false)
  expect(isContinuationAgentPickable('claude', ['claude'], rows)).toBe(false)
})
