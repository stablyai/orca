import { describe, expect, it } from 'vitest'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/cli-agent-caller-capability'
import {
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { decideAgentLaunchMode } from '../../../../agent-launch/agent-launch-mode'
import { callerRendersLaunchedChat } from './agent-launch-caller-selection'

describe('callerRendersLaunchedChat', () => {
  it('allows paired CLI callers to launch registered structured agents like omp and pi as chat', () => {
    const pairedCliContext = {
      caller: { kind: 'paired-device' as const, deviceId: 'dev-win', agent: true as const },
      clientKind: 'runtime' as const,
      clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
    }

    expect(callerRendersLaunchedChat(pairedCliContext, 'omp')).toBe(true)
    expect(callerRendersLaunchedChat(pairedCliContext, 'pi')).toBe(true)

    const receipt = decideAgentLaunchMode({
      placement: {
        agent: 'omp',
        callerRendersStructured: callerRendersLaunchedChat(pairedCliContext, 'omp')
      },
      settings: { agentDefaultSurface: 'chat' }
    })
    expect(receipt.mode).toBe('structured')
  })

  it('allows paired CLI callers identified only by CLI_AGENT_CALLER_CLIENT_CAPABILITY', () => {
    const context = {
      caller: undefined,
      clientKind: 'runtime' as const,
      clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
    }
    expect(callerRendersLaunchedChat(context, 'omp')).toBe(true)
  })

  it('downgrades legacy UI clients without registered-agent chat capabilities to terminal', () => {
    const legacyMobile = {
      caller: { kind: 'paired-device' as const, deviceId: 'phone-1' },
      clientKind: 'mobile' as const,
      clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
    }
    const legacyDesktop = {
      caller: { kind: 'desktop' as const },
      clientKind: 'runtime' as const,
      clientCapabilities: []
    }

    expect(callerRendersLaunchedChat(legacyMobile, 'omp')).toBe(false)
    expect(callerRendersLaunchedChat(legacyDesktop, 'omp')).toBe(false)
    expect(callerRendersLaunchedChat(legacyMobile, 'claude')).toBe(true)
    expect(callerRendersLaunchedChat(legacyDesktop, 'codex')).toBe(true)

    const receipt = decideAgentLaunchMode({
      placement: {
        agent: 'omp',
        callerRendersStructured: callerRendersLaunchedChat(legacyMobile, 'omp')
      },
      settings: { agentDefaultSurface: 'chat' }
    })
    expect(receipt).toMatchObject({
      mode: 'terminal',
      preferred: 'structured',
      reason: 'client_cannot_render_chat'
    })
  })

  it('checks explicit UI capabilities for non-CLI paired clients', () => {
    const capableUi = {
      caller: { kind: 'paired-device' as const, deviceId: 'desktop-2' },
      clientKind: 'runtime' as const,
      clientCapabilities: [
        STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
        STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
      ]
    }
    expect(callerRendersLaunchedChat(capableUi, 'omp')).toBe(true)
    expect(callerRendersLaunchedChat(capableUi, 'pi')).toBe(false)

    const piCapableUi = {
      ...capableUi,
      clientCapabilities: [
        ...capableUi.clientCapabilities,
        PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY
      ]
    }
    expect(callerRendersLaunchedChat(piCapableUi, 'pi')).toBe(true)
  })
})
