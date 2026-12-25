import { describe, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { REGISTERED_STRUCTURED_AGENTS } from '../agent-launch/agent-launch-support-place'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { isNativeChatAgent } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import { CODEM_LAUNCH_SPEC } from './codem-acp-launch-spec'

describe('CODEM_LAUNCH_SPEC', () => {
  it('registers codem as a structured ACP chat agent', () => {
    expect(acpLaunchSpecFor('codem')).toBe(CODEM_LAUNCH_SPEC)
    expect(REGISTERED_STRUCTURED_AGENTS).toContain('codem')
    expect(structuredAgentRuntimeMetadata('codem')?.definition.agent).toBe('codem')
    expect(isNativeChatAgent('codem')).toBe(true)
  })

  // `codem --acp` is rejected (`unexpected argument '--acp'`); ACP is the acp subcommand. A model can
  // only arrive here, since the server refuses session/set_model.
  it('launches the acp subcommand and passes a picked model on the launch line', () => {
    expect(CODEM_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual(['acp'])
    expect(
      CODEM_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [], model: 'codem/auto' })
    ).toEqual(['acp', '--model', 'codem/auto'])
    expect(CODEM_LAUNCH_SPEC.launchesWithModel).toBe(true)
    // A reopened chat keeps its picked model only from the launch line: no session setter exists.
    expect(CODEM_LAUNCH_SPEC.launchesWithModelOnResume).toBe(true)
  })

  // No bypass flag: Full access answers the agent's permission requests instead.
  it('adds no permission bypass to any launch', () => {
    expect(CODEM_LAUNCH_SPEC.args({ fullAccess: true, pluginDirs: [] })).toEqual(
      CODEM_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })
    )
    expect(CODEM_LAUNCH_SPEC.permissionModeConfig).toBeUndefined()
  })

  it('signs in through the CLI, which owns the Feishu OAuth flow', () => {
    expect(agentSessionSetupFor('codem')?.loginCommand).toEqual(['codem', 'auth', 'login'])
    expect(CODEM_LAUNCH_SPEC.loginCommand).toEqual(['codem', 'auth', 'login'])
  })
})
