import { describe, expect, it } from 'vitest'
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
})
