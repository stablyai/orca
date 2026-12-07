import { expect, it } from 'vitest'
import { listAgentPickerEntries } from './agent-launch-picker-listing'
import type { AgentPickerEntry } from './agent-launch-picker'

it('lists only agents the host can launch until a search names another', () => {
  const entry = (label: string, row: AgentPickerEntry['rows'][number]): AgentPickerEntry => ({
    agent: row.agent,
    label,
    rows: [row],
    surfaces: row.kind === 'chat-unavailable' ? [] : ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: {},
    catalog: { origin: 'unknown' }
  })
  const notInstalled = [
    entry('Cline', { kind: 'chat', agent: 'cline', setup: true }),
    entry('Grok', { kind: 'chat-unavailable', agent: 'grok', reason: 'not-installed' })
  ]
  const entries = [
    entry('Claude', { kind: 'chat', agent: 'claude' }),
    entry('Codex', { kind: 'cli', agent: 'codex' }),
    ...notInstalled
  ]
  const listed = (...args: Parameters<typeof listAgentPickerEntries>) =>
    listAgentPickerEntries(...args).map((row) => row.label)
  expect(listed(entries, '')).toEqual(['Claude', 'Codex'])
  expect(listed(entries, 'cli')).toEqual(['Cline'])
  // The agent in use stays, and a host with none ready keeps a first agent findable.
  expect(listed(entries, ' ', 'grok')).toEqual(['Claude', 'Codex', 'Grok'])
  expect(listed(notInstalled, '')).toEqual(['Cline', 'Grok'])
})
