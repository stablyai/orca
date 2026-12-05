import { describe, expect, it } from 'vitest'
import { agentPermissionArgsForLaunch } from './agent-permission-args'
import { agentPermissionChoices } from './tui-agent-permission-choice'
import { liftAgentPermissionArgs } from './tui-agent-permission-lift'

describe('Gemini CLI approval mode permission boundary', () => {
  it('injects --approval-mode auto_edit when auto permission is active', () => {
    expect(agentPermissionArgsForLaunch('gemini', 'auto', '--model gemini-2.5-pro')).toBe(
      '--approval-mode auto_edit'
    )
  })

  it('injects --approval-mode auto_edit when accept-edits permission is active', () => {
    expect(agentPermissionArgsForLaunch('gemini', 'accept-edits', '--model gemini-2.5-pro')).toBe(
      '--approval-mode auto_edit'
    )
  })

  it('injects --approval-mode yolo when full-access permission is active', () => {
    expect(agentPermissionArgsForLaunch('gemini', 'full-access', '--model gemini-2.5-pro')).toBe(
      '--approval-mode yolo'
    )
  })

  it('injects --approval-mode default when ask permission is active', () => {
    expect(agentPermissionArgsForLaunch('gemini', 'ask', '--model gemini-2.5-pro')).toBe(
      '--approval-mode default'
    )
  })

  it('suppresses approval mode injection when user args already pass --approval-mode', () => {
    expect(
      agentPermissionArgsForLaunch(
        'gemini',
        'auto',
        '--model gemini-2.5-pro --approval-mode default'
      )
    ).toBeNull()
  })

  it('lifts --approval-mode yolo to full-access permission mode', () => {
    expect(
      liftAgentPermissionArgs('gemini', '--model gemini-2.5-pro --approval-mode yolo')
    ).toEqual({
      choice: 'full-access',
      args: '--model gemini-2.5-pro'
    })
  })

  it('lifts --approval-mode auto_edit to accept-edits permission mode', () => {
    expect(liftAgentPermissionArgs('gemini', '--approval-mode auto_edit')).toEqual({
      choice: 'accept-edits',
      args: ''
    })
  })

  it('offers own, ask, accept-edits, auto, and full-access choices for gemini', () => {
    expect(agentPermissionChoices('gemini')).toEqual([
      'own',
      'ask',
      'accept-edits',
      'auto',
      'full-access'
    ])
  })
})
