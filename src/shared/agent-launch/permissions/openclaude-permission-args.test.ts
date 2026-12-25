import { describe, expect, it } from 'vitest'
import type { AgentPickerDraft, AgentPickerEntry } from '../picker/agent-launch-picker'
import { agentPickerArgumentPermission } from '../picker/agent-launch-picker-permission'
import { withoutFullAccessArgs, withoutFullAccessCommand } from './agent-full-access-args'
import {
  agentArgsSetPermission,
  agentPermissionArgsForLaunch,
  analyzeAgentChoiceWords
} from './agent-permission-args'

function openClaudeDraft(args: string): { entry: AgentPickerEntry; draft: AgentPickerDraft } {
  const entry: AgentPickerEntry = {
    agent: 'openclaude',
    label: 'OpenClaude',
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
    draft: { agent: 'openclaude', surface: 'terminal', choices: {}, arguments: args }
  }
}

describe('OpenClaude permission argument recognition', () => {
  it.each([
    ['--permission-mode plan'],
    ['--permission-mode=acceptEdits'],
    ['--allow-dangerously-skip-permissions'],
    ['--allowed-tools Bash Edit'],
    ['--disallowed-tools WebFetch'],
    ['--yolo']
  ])('suppresses full-access injection when user args already pass %s', (userArgs) => {
    expect(agentArgsSetPermission('openclaude', userArgs)).toBe(true)
    expect(agentPermissionArgsForLaunch('openclaude', 'full-access', userArgs)).toBeNull()
  })

  it('keeps full-access injection when permission flags appear only after --', () => {
    expect(agentArgsSetPermission('openclaude', '-- --permission-mode plan')).toBe(false)
    expect(
      agentPermissionArgsForLaunch('openclaude', 'full-access', '-- --permission-mode plan')
    ).toBe('--dangerously-skip-permissions')
  })

  it('keeps --model, --verbose, and variadic tool flags non-opaque in picker analysis', () => {
    const args = '--verbose --model sonnet --permission-mode plan'
    expect(analyzeAgentChoiceWords('openclaude', args.split(' ')).roles).not.toContain('uncertain')
    const { entry, draft } = openClaudeDraft(args)
    const permission = agentPickerArgumentPermission(entry, draft)
    expect(permission?.opaque).toBe(false)
    expect(permission?.flag).toBe('--permission-mode plan')
    expect(permission?.value).toBe('plan')
    expect(permission?.remainingArguments).toBe('--verbose --model sonnet')

    const variadic = analyzeAgentChoiceWords('openclaude', [
      '--allowed-tools',
      'Bash',
      'Edit',
      '--verbose'
    ])
    expect(variadic.roles).toEqual([
      'option:--allowed-tools',
      'value:--allowed-tools',
      'value:--allowed-tools',
      'option:--verbose'
    ])
  })

  it('strips --yolo alongside Claude full-access forms when full access is blocked', () => {
    expect(withoutFullAccessArgs('openclaude', '--model sonnet --yolo', 'posix')).toBe(
      '--model sonnet'
    )
    expect(
      withoutFullAccessCommand('openclaude', 'openclaude --model sonnet --yolo', 'posix')
    ).toBe('openclaude --model sonnet')
  })
})
