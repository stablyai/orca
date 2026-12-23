import { describe, expect, it } from 'vitest'
import type { AgentPickerDraft, AgentPickerEntry } from '../picker/agent-launch-picker'
import {
  agentPickerArgumentPermission,
  editAgentPickerPermission
} from '../picker/agent-launch-picker-permission'
import { analyzeAgentChoiceWords } from './agent-permission-args'
import { agentPermissionArgs, agentPermissionChoices } from './tui-agent-permission-choice'
import { liftAgentPermissionArgs } from './tui-agent-permission-lift'

function grokDraft(args: string): { entry: AgentPickerEntry; draft: AgentPickerDraft } {
  const entry: AgentPickerEntry = {
    agent: 'grok',
    label: 'Grok',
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
    draft: { agent: 'grok', surface: 'terminal', choices: {}, arguments: args }
  }
}

describe('Grok permission argument inventory', () => {
  it.each([
    ['--continue --always-approve', '--permission-mode default --continue'],
    ['-c --always-approve', '--permission-mode default -c'],
    ['--debug --no-memory --always-approve', '--permission-mode default --debug --no-memory'],
    [
      '--cwd /tmp/repo --permission-mode bypassPermissions',
      '--permission-mode default --cwd /tmp/repo'
    ],
    ['--max-turns 2 --always-approve', '--permission-mode default --max-turns 2'],
    ['--single prompt --always-approve', '--permission-mode default --single prompt'],
    ['-p prompt --always-approve', '--permission-mode default -p prompt'],
    ['--print prompt --always-approve', '--permission-mode default --print prompt']
  ])('replaces a trailing permission flag in %s', (args, expected) => {
    const { entry, draft } = grokDraft(args)
    expect(analyzeAgentChoiceWords('grok', args.split(' ')).roles).not.toContain('uncertain')
    expect(agentPickerArgumentPermission(entry, draft)?.opaque).toBe(false)
    const once = editAgentPickerPermission(entry, draft, 'ask')
    expect(once.arguments).toBe(expected)
    expect(editAgentPickerPermission(entry, once, 'ask').arguments).toBe(expected)
  })

  it.each([
    '--resume --always-approve',
    '-r --always-approve',
    '--worktree feature --permission-mode bypassPermissions',
    '-w --always-approve'
  ])('leaves optional-value flag %s opaque', (args) => {
    const { entry, draft } = grokDraft(args)
    expect(agentPickerArgumentPermission(entry, draft)?.opaque).toBe(true)
    expect(editAgentPickerPermission(entry, draft, 'ask').arguments).toBe(args)
  })

  it('lifts every Orca-written Grok permission recipe after other options', () => {
    for (const choice of agentPermissionChoices('grok')) {
      const recipe = agentPermissionArgs('grok', choice)
      if (recipe) {
        expect(liftAgentPermissionArgs('grok', `--continue --max-turns 5 ${recipe}`)).toEqual({
          choice,
          args: '--continue --max-turns 5'
        })
      }
    }
  })
})
