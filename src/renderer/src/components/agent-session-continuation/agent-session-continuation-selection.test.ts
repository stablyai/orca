import { expect, it } from 'vitest'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  buildNewTabAgentMenuRows,
  type NewTabAgentMenuRow
} from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { isContinuationAgentPickable } from './agent-session-continuation-selection'

it('makes a chat-only agent pickable under a terminal default only while its chat can run', () => {
  const dshPickable = (
    chatProgram: 'available' | 'installable' | 'missing' | 'unknown',
    answer: 'yes' | 'not-on-host' | 'too-old' = 'yes'
  ): boolean => {
    const rows = buildNewTabAgentMenuRows({
      settings: { agentDefaultSurface: 'terminal', disabledTuiAgents: [] },
      detectedOnHost: ['claude'],
      chatAgents: ['claude', 'dsh'],
      chatProgram: (agent) => (agent === 'dsh' ? chatProgram : 'available'),
      hostChatAnswer: (agent) => (agent === 'dsh' ? answer : 'yes'),
      includeChatOnlyInstalled: true
    })
    expect(isContinuationAgentPickable('claude', ['claude'], rows)).toBe(true)
    return isContinuationAgentPickable('dsh', ['claude'], rows)
  }
  expect(dshPickable('available')).toBe(true)
  expect(dshPickable('installable')).toBe(false)
  expect(dshPickable('missing')).toBe(false)
  expect(dshPickable('unknown')).toBe(false)
  expect(dshPickable('available', 'not-on-host')).toBe(false)
  expect(dshPickable('available', 'too-old')).toBe(false)
})

it('needs an offer for a chat that installs its agent first and never picks an unavailable one', () => {
  const rows: NewTabAgentMenuRow[] = [
    { kind: 'chat', agent: 'cline', setup: true },
    { kind: 'chat-unavailable', agent: 'grok', reason: 'too-old' }
  ]
  const pickable = (agent: TuiAgent, offered: TuiAgent[]): boolean =>
    isContinuationAgentPickable(agent, offered, rows)
  expect(pickable('cline', [])).toBe(false)
  expect(pickable('cline', ['cline'])).toBe(true)
  expect(pickable('grok', ['grok'])).toBe(false)
})
