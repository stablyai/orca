import { describe, expect, it } from 'vitest'
import { createProgramStatusProjector } from '../../program-status/agent-status-projector'
import { checkAgentLaunchModelPreferences } from './agent-launch-model-preferences'
import { resolveTuiAgentLaunchEnv } from './tui-agent-launch-defaults'

describe('DSH CLI permissions, model overrides, and OSC identity', () => {
  it('sets DSH_PERMISSION_MODE for full-access while respecting user env and own override', () => {
    const fullAccess = {
      agentPermissionDefault: 'full-access' as const,
      agentPermissionOverrides: {}
    }
    expect(
      resolveTuiAgentLaunchEnv('dsh', {
        ...fullAccess,
        agentDefaultEnv: { dsh: { DSH_TUI_THEME: 'dark' } }
      })
    ).toEqual({ DSH_PERMISSION_MODE: 'danger-full-access', DSH_TUI_THEME: 'dark' })
    expect(
      resolveTuiAgentLaunchEnv('dsh', {
        ...fullAccess,
        agentDefaultEnv: { dsh: { DSH_PERMISSION_MODE: 'workspace-write' } }
      })
    ).toEqual({ DSH_PERMISSION_MODE: 'workspace-write' })
    expect(
      resolveTuiAgentLaunchEnv('dsh', { ...fullAccess, agentPermissionOverrides: { dsh: 'own' } })
    ).toEqual({})
  })

  it('allows session-only model/effort for DSH in chat mode and refuses terminal mode or unknown effort', () => {
    expect(
      checkAgentLaunchModelPreferences({
        agent: 'dsh',
        surface: 'chat',
        model: 'deepseek/deepseek-reasoner',
        effort: 'high'
      })
    ).toEqual({ preferences: { model: 'deepseek/deepseek-reasoner', effort: 'high' } })

    const terminalRefusal = checkAgentLaunchModelPreferences({
      agent: 'dsh',
      surface: 'terminal',
      model: 'deepseek/deepseek-reasoner'
    })
    expect('refusal' in terminalRefusal && terminalRefusal.refusal.code).toBe('invalid_argument')

    const badEffort = checkAgentLaunchModelPreferences({
      agent: 'dsh',
      model: 'deepseek/deepseek-reasoner',
      effort: 'turbo'
    })
    expect('refusal' in badEffort && badEffort.refusal.code).toBe('invalid_argument')
  })

  it('canonicalizes OSC 7501 app=dsh-tui to agentType dsh', () => {
    const projector = createProgramStatusProjector(() => 1_700_000_000_000)
    const { payloads } = projector.process('\x1b]7501;state=working:app=dsh-tui\x07')
    expect(payloads[0]?.payload.agentType).toBe('dsh')
  })
})
