import { describe, expect, it } from 'vitest'
import { uniqueSourceArgValue } from '../choices/agent-choice-args'
import type { AgentPickerDraft, AgentPickerEntry } from '../picker/agent-launch-picker'
import {
  agentPickerArgumentPermission,
  editAgentPickerPermission
} from '../picker/agent-launch-picker-permission'
import { analyzeAgentChoiceWords } from './agent-permission-args'
import { agentPermissionArgs, agentPermissionChoices } from './tui-agent-permission-choice'
import { liftAgentPermissionArgs } from './tui-agent-permission-lift'

function codexDraft(args: string): { entry: AgentPickerEntry; draft: AgentPickerDraft } {
  const entry: AgentPickerEntry = {
    agent: 'codex',
    label: 'Codex',
    rows: [],
    surfaces: ['terminal'],
    defaultSurface: 'terminal',
    terminal: {},
    structured: {},
    catalog: { origin: 'unknown' },
    arguments: args
  }
  return {
    entry,
    draft: { agent: 'codex', surface: 'terminal', choices: {}, arguments: args }
  }
}

describe('Codex --no-daemon launch argument analysis', () => {
  it.each([
    ['--no-daemon --yolo', '--approve-for-me --no-daemon'],
    ['--no-daemon --full-auto', '--approve-for-me --no-daemon'],
    ['--no-daemon --dangerously-bypass-approvals-and-sandbox', '--approve-for-me --no-daemon']
  ])('replaces a trailing permission flag in %s', (args, expected) => {
    const { entry, draft } = codexDraft(args)
    expect(analyzeAgentChoiceWords('codex', args.split(' ')).roles).not.toContain('uncertain')
    expect(agentPickerArgumentPermission(entry, draft)?.opaque).toBe(false)
    const once = editAgentPickerPermission(entry, draft, 'auto')
    expect(once.arguments).toBe(expected)
    expect(editAgentPickerPermission(entry, once, 'auto').arguments).toBe(expected)
  })

  it('lifts every Orca-written Codex permission recipe after --no-daemon', () => {
    for (const choice of agentPermissionChoices('codex')) {
      const recipe = agentPermissionArgs('codex', choice)
      if (recipe) {
        expect(liftAgentPermissionArgs('codex', `--no-daemon ${recipe}`)).toEqual({
          choice,
          args: '--no-daemon'
        })
      }
    }
  })

  it('recognizes model and effort options after --no-daemon', () => {
    expect(uniqueSourceArgValue('codex', '--no-daemon --model gpt-5.4', 'model')).toBe('gpt-5.4')
    expect(
      uniqueSourceArgValue('codex', '--no-daemon -c model_reasoning_effort=high', 'effort')
    ).toBe('high')
  })
})
