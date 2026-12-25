import { describe, expect, it } from 'vitest'
import type { AgentPickerDraft, AgentPickerEntry } from '../picker/agent-launch-picker'
import {
  agentPickerArgumentPermission,
  editAgentPickerPermission
} from '../picker/agent-launch-picker-permission'
import { analyzeAgentChoiceWords } from './agent-permission-args'
import { withoutClaudeRootBypass } from './claude-root-bypass-launch'

function claudeDraft(args: string): { entry: AgentPickerEntry; draft: AgentPickerDraft } {
  const entry: AgentPickerEntry = {
    agent: 'claude',
    label: 'Claude',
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
    draft: { agent: 'claude', surface: 'terminal', choices: {}, arguments: args }
  }
}

describe('Claude launch argument inventory', () => {
  it('recognizes zero-operand switches and variadic file specs before permission flags', () => {
    expect(
      analyzeAgentChoiceWords('claude', [
        '--allow-account-switch',
        '--tmux',
        '--file',
        'file_abc:doc.txt',
        'file_def:img.png',
        '--permission-mode',
        'plan'
      ]).roles
    ).toEqual([
      'option:--allow-account-switch',
      'option:--tmux',
      'option:--file',
      'value:--file',
      'value:--file',
      'option:--permission-mode',
      'value:--permission-mode'
    ])
  })

  it.each([
    [
      '--allow-account-switch --permission-mode plan',
      '--allow-account-switch',
      '--dangerously-skip-permissions --allow-account-switch'
    ],
    ['--tmux --permission-mode plan', '--tmux', '--dangerously-skip-permissions --tmux'],
    [
      '--file file_abc:doc.txt file_def:img.png --permission-mode plan',
      '--file file_abc:doc.txt file_def:img.png',
      '--dangerously-skip-permissions --file file_abc:doc.txt file_def:img.png'
    ]
  ])('keeps %s editable as a permission carrier', (args, remaining, edited) => {
    const { entry, draft } = claudeDraft(args)
    const permission = agentPickerArgumentPermission(entry, draft)
    expect(permission?.opaque).toBe(false)
    expect(permission?.flag).toBe('--permission-mode plan')
    expect(permission?.value).toBe('plan')
    expect(permission?.remainingArguments).toBe(remaining)
    expect(editAgentPickerPermission(entry, draft, 'full-access').arguments).toBe(edited)
  })

  it('removes the root bypass switch after the new Claude-only switches and file specs', () => {
    expect(
      withoutClaudeRootBypass(
        'claude --allow-account-switch --dangerously-skip-permissions',
        'claude',
        'posix'
      )
    ).toBe('claude --allow-account-switch')
    expect(
      withoutClaudeRootBypass('claude --tmux --dangerously-skip-permissions', 'claude', 'posix')
    ).toBe('claude --tmux')
    expect(
      withoutClaudeRootBypass(
        'claude --file file_abc:doc.txt file_def:img.png --dangerously-skip-permissions',
        'claude',
        'posix'
      )
    ).toBe('claude --file file_abc:doc.txt file_def:img.png')
  })
})
