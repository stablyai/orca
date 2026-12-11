import { expect, it } from 'vitest'
import { acpSessionSlashCommand } from '../options/acp-session-slash-command'
import { GROK_ACP_DIALECT } from './grok-dialect'

it('lists the skills Grok reports among its session commands as skills', () => {
  // Row shapes grok-build's `available_commands` sends: a built-in, a plugin skill, a workflow.
  const rows = [
    { name: 'compact', description: 'Compress conversation history to save context window' },
    {
      name: 'setup-pstack',
      description: 'Set up pstack in this repo',
      input: { hint: '[target]' },
      _meta: {
        scope: 'plugin',
        path: '/Users/me/.grok/installed-plugins/pstack/skills/setup-pstack/SKILL.md',
        bareName: 'setup-pstack',
        qualifiedName: 'pstack:setup-pstack',
        pluginName: 'pstack'
      }
    },
    {
      name: 'nightly',
      description: 'Workflow: Run the nightly checks',
      input: { hint: '[--agent-budget N] [--effort LEVEL] [args]' },
      _meta: { workflowSource: 'project', workflowPath: '/repo/.grok/workflows/nightly.md' }
    }
  ]
  expect(rows.map((row) => acpSessionSlashCommand(row, GROK_ACP_DIALECT, false))).toEqual([
    {
      name: 'compact',
      kind: 'command',
      description: 'Compress conversation history to save context window'
    },
    {
      name: 'setup-pstack',
      kind: 'skill',
      description: 'Set up pstack in this repo',
      argumentHint: '[target]'
    },
    {
      name: 'nightly',
      kind: 'command',
      description: 'Workflow: Run the nightly checks',
      argumentHint: '[--agent-budget N] [--effort LEVEL] [args]'
    }
  ])
})

it('keeps a row with a scope Grok does not treat as a skill scope a command', () => {
  const row = {
    name: 'pr-cleanup',
    description: 'Clean up the PR',
    _meta: { scope: 'workflow', path: '.grok/workflows/pr-cleanup.rhai' }
  }
  expect(acpSessionSlashCommand(row, GROK_ACP_DIALECT, false)).toEqual({
    name: 'pr-cleanup',
    kind: 'command',
    description: 'Clean up the PR'
  })
})
