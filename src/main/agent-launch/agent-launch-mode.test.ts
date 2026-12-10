import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LAUNCH_VOCABULARY,
  decideAgentLaunchMode,
  downgradeAgentLaunchModeForStructuredRefusal,
  resolveAgentLaunchModeOnHost
} from './agent-launch-mode'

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
    ).rejects.toMatchObject({ reason: 'chat_only' })
  })

  it('refuses after the host definitively refuses the chat', () => {
    expect(() =>
      downgradeAgentLaunchModeForStructuredRefusal(chat(), DEFAULT_LAUNCH_VOCABULARY, {
        phase: 'created-workspace',
        agent: 'custom-acp'
      })
    ).toThrowError(expect.objectContaining({ reason: 'chat_only' }))
  })
})
