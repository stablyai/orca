import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LAUNCH_VOCABULARY,
  decideAgentLaunchMode,
  downgradeAgentLaunchModeForStructuredRefusal,
  resolveAgentLaunchModeOnHost
} from './agent-launch-mode'
import {
  AgentLaunchSurfaceRefusedAfterEffectsError,
  AgentLaunchSurfaceUnavailableError
} from './agent-launch-surface-refusal'

describe('decideAgentLaunchMode', () => {
  it('refuses a chat the host can run but the client cannot show as a client limit, not a runtime one', () => {
    expect(() =>
      decideAgentLaunchMode({
        placement: { agent: 'antigravity', callerRendersStructured: false },
        settings: {},
        surface: 'chat'
      })
    ).toThrowError(expect.objectContaining({ reason: 'client_cannot_render_chat' }))
  })
})

describe('chat-only agents never fall back to a terminal', () => {
  const chat = () =>
    decideAgentLaunchMode({
      placement: { agent: 'custom-acp', callerRendersStructured: true },
      settings: {},
      surface: 'chat'
    })

  it('refuses when the host support lookup fails', async () => {
    const runtime = {
      getStructuredAgentSessionCreateSupport: async () => {
        throw new Error('host unreachable')
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the support lookup is reached.
    const host = runtime as unknown as Parameters<typeof resolveAgentLaunchModeOnHost>[0]
    await expect(
      resolveAgentLaunchModeOnHost(host, chat(), { worktreeId: 'wt-1' }, 'custom-acp')
    ).rejects.toMatchObject({ reason: 'structured_support_unknown', data: { chatOnly: true } })
  })

  it('keeps a WSL refusal recognizable so its recovery steps still apply', async () => {
    const runtime = {
      getStructuredAgentSessionCreateSupport: async () => ({ supported: false, reason: 'wsl' })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the support lookup is reached.
    const host = runtime as unknown as Parameters<typeof resolveAgentLaunchModeOnHost>[0]
    const defaultChat = decideAgentLaunchMode({
      placement: { agent: 'custom-acp', callerRendersStructured: true },
      settings: {}
    })
    const refusal = await resolveAgentLaunchModeOnHost(
      host,
      defaultChat,
      { worktreeId: 'wt-1' },
      'custom-acp'
    ).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(AgentLaunchSurfaceUnavailableError)
    expect(refusal).toMatchObject({ reason: 'wsl_execution_runtime' })
  })

  it('refuses after the host definitively refuses the chat', () => {
    expect(() =>
      downgradeAgentLaunchModeForStructuredRefusal(chat(), DEFAULT_LAUNCH_VOCABULARY, {
        phase: 'created-workspace',
        agent: 'custom-acp'
      })
    ).toThrowError(expect.objectContaining({ reason: 'structured_unsupported_on_host' }))
  })

  it('does not claim the launch had no effects once its workspace exists', () => {
    const refuse = (phase: 'before-effects' | 'created-workspace') => {
      try {
        downgradeAgentLaunchModeForStructuredRefusal(chat(), DEFAULT_LAUNCH_VOCABULARY, {
          phase,
          agent: 'custom-acp'
        })
      } catch (error) {
        return error
      }
      return null
    }
    expect(refuse('before-effects')).toBeInstanceOf(AgentLaunchSurfaceUnavailableError)
    expect(refuse('created-workspace')).toBeInstanceOf(AgentLaunchSurfaceRefusedAfterEffectsError)
    expect(refuse('created-workspace')).not.toBeInstanceOf(AgentLaunchSurfaceUnavailableError)
  })
})
