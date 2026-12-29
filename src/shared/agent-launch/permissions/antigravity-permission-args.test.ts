import { describe, expect, it } from 'vitest'
import type { AgentPickerDraft, AgentPickerEntry } from '../picker/agent-launch-picker'
import {
  agentPickerArgumentPermission,
  editAgentPickerPermission
} from '../picker/agent-launch-picker-permission'
import { agentPermissionArgsForLaunch } from './agent-permission-args'
import { liftAgentPermissionArgs } from './tui-agent-permission-lift'

describe('Antigravity Approve-for-Me permission boundary', () => {
  it.each([
    ['--mode plan'],
    ['-mode plan'],
    ['-mode=accept-edits'],
    ['--dangerously-skip-permissions'],
    ['-dangerously-skip-permissions']
  ])('suppresses --mode auto when user args already pass %s', (userArgs) => {
    expect(agentPermissionArgsForLaunch('antigravity', 'auto', userArgs)).toBeNull()
  })

  it('lifts --mode auto to auto permission mode while preserving Go alias -mode auto', () => {
    expect(liftAgentPermissionArgs('antigravity', '--model pro --mode auto')).toEqual({
      choice: 'auto',
      args: '--model pro'
    })
    expect(liftAgentPermissionArgs('antigravity', '-mode auto --effort high')).toEqual({
      choice: null,
      args: '-mode auto --effort high'
    })
  })

  it.each([
    ['--continue --dangerously-skip-permissions', 'full-access', '--continue'],
    ['-c --dangerously-skip-permissions', 'full-access', '-c'],
    ['--sandbox --mode auto', 'auto', '--sandbox'],
    ['--remote-control --mode auto', 'auto', '--remote-control'],
    ['--hub --hub-port 4400 --mode auto', 'auto', '--hub --hub-port 4400'],
    ['--no-server --new-project --mode auto', 'auto', '--no-server --new-project']
  ])('lifts permission past agy switches in %s', (userArgs, choice, args) => {
    expect(liftAgentPermissionArgs('antigravity', userArgs)).toEqual({ choice, args })
  })

  it('removes the permission flag when the picker picks another choice after agy switches', () => {
    // agy parses Go flags: zero-operand switches such as --continue need no value.
    const entry: AgentPickerEntry = {
      agent: 'antigravity',
      label: 'Antigravity',
      rows: [],
      surfaces: ['terminal'],
      defaultSurface: 'terminal',
      terminal: { permissionMode: 'own' },
      structured: { permissionMode: 'own' },
      arguments: '--continue --dangerously-skip-permissions',
      catalog: { origin: 'unknown' },
      ownerKey: 'antigravity'
    }
    const draft: AgentPickerDraft = {
      agent: 'antigravity',
      surface: 'terminal',
      choices: { permissionMode: 'own' }
    }
    expect(agentPickerArgumentPermission(entry, draft)?.remainingArguments).toBe('--continue')
    expect(editAgentPickerPermission(entry, draft, 'ask').arguments).toBe('--continue')
  })

  it('reads --hub-port as a value option so a following flag is still recognized', () => {
    expect(agentPermissionArgsForLaunch('antigravity', 'auto', '--hub-port 4400')).toBe(
      '--mode auto'
    )
    expect(agentPermissionArgsForLaunch('antigravity', 'auto', '--hub-port 4400 --sandbox')).toBe(
      '--mode auto'
    )
  })
})
