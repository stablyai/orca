import { describe, expect, it } from 'vitest'
import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentPickerEntry } from './agent-launch-picker'
import { agentPickerArgumentPermission } from './agent-launch-picker-permission'

describe('agentPickerArgumentPermission', () => {
  it.each<[TuiAgent, string, string]>([
    ['codex', '--full-auto --model gpt-5', '--full-auto'],
    ['codex', '-sread-only --model gpt-5', '-sread-only'],
    ['codex', '--sandbox read-only --model gpt-5', 'read-only'],
    ['claude', '--allowedTools Read Write --model sonnet', 'Read Write'],
    ['codex', '--profile work --sandbox read-only', 'read-only'],
    ['codex', '--profile work --full-auto task', '--full-auto'],
    ['gemini', '--approval-mode plan', 'plan']
  ])('reads only the words %s %s gives its permission option', (agent, args, value) => {
    const entry: AgentPickerEntry = {
      agent,
      label: agent,
      rows: [],
      surfaces: ['terminal'],
      defaultSurface: 'terminal',
      terminal: {},
      structured: {},
      catalog: { origin: 'unknown' },
      arguments: args
    }
    const draft = { agent, surface: 'terminal', choices: {}, arguments: args } as const
    expect(agentPickerArgumentPermission(entry, draft)?.value).toBe(value)
  })
})
