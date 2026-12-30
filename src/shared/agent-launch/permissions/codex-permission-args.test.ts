import { describe, expect, it } from 'vitest'
import type { AgentPickerDraft, AgentPickerEntry } from '../picker/agent-launch-picker'
import {
  agentPickerArgumentPermission,
  editAgentPickerPermission
} from '../picker/agent-launch-picker-permission'
import { liftAgentPermissionArgs } from './tui-agent-permission-lift'

describe('Codex launch option boundary', () => {
  it('keeps the permission recipe recognized past a control switch', () => {
    expect(
      liftAgentPermissionArgs('codex', '--search --dangerously-bypass-approvals-and-sandbox')
    ).toEqual({
      choice: 'full-access',
      args: '--search'
    })
  })

  it.each([
    ['--worktree --dangerously-bypass-approvals-and-sandbox', 'full-access', '--worktree'],
    [
      '--strict-config --dangerously-bypass-approvals-and-sandbox',
      'full-access',
      '--strict-config'
    ],
    ['--cloud --dangerously-bypass-approvals-and-sandbox', 'full-access', '--cloud'],
    [
      '--dangerously-bypass-hook-trust --dangerously-bypass-approvals-and-sandbox',
      'full-access',
      '--dangerously-bypass-hook-trust'
    ],
    ['--worktree --approve-for-me', 'auto', '--worktree']
  ])('lifts permission past codex switches in %s', (userArgs, choice, args) => {
    expect(liftAgentPermissionArgs('codex', userArgs)).toEqual({ choice, args })
  })

  it.each([
    ['--profile work --approve-for-me', '--profile work'],
    ['-p work --approve-for-me', '-p work'],
    ['--cd /repo --approve-for-me', '--cd /repo'],
    ['-C /repo --approve-for-me', '-C /repo'],
    ['--add-dir /extra --approve-for-me', '--add-dir /extra'],
    ['--remote ws://host:1234 --approve-for-me', '--remote ws://host:1234'],
    ['--remote-auth-token-env TOKEN --approve-for-me', '--remote-auth-token-env TOKEN'],
    ['--env dev --approve-for-me', '--env dev'],
    ['-i shot.png --approve-for-me', '-i shot.png'],
    ['--image shot.png --approve-for-me', '--image shot.png'],
    ['-i one.png two.png --approve-for-me', '-i one.png two.png'],
    ['-pwork --approve-for-me', '-pwork'],
    ['-C/repo --approve-for-me', '-C/repo']
  ])('lifts permission past codex value option in %s', (userArgs, args) => {
    expect(liftAgentPermissionArgs('codex', userArgs)).toEqual({ choice: 'auto', args })
  })

  it('removes the permission flag when the picker picks another choice after a codex switch', () => {
    const entry: AgentPickerEntry = {
      agent: 'codex',
      label: 'Codex',
      rows: [],
      surfaces: ['terminal'],
      defaultSurface: 'terminal',
      terminal: { permissionMode: 'own' },
      structured: { permissionMode: 'own' },
      arguments: '--worktree --dangerously-bypass-approvals-and-sandbox',
      catalog: { origin: 'unknown' },
      ownerKey: 'codex'
    }
    const draft: AgentPickerDraft = {
      agent: 'codex',
      surface: 'terminal',
      choices: { permissionMode: 'own' }
    }
    expect(agentPickerArgumentPermission(entry, draft)?.remainingArguments).toBe('--worktree')
    expect(editAgentPickerPermission(entry, draft, 'ask').arguments).toBe(
      '-a on-request -s read-only -c approvals_reviewer=user --worktree'
    )
  })
})
