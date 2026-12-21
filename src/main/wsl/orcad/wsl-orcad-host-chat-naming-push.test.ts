import { describe, expect, it, vi } from 'vitest'
import { RUNTIME_CAPABILITIES } from '../../../shared/remote-runtime/protocol/protocol-version'
import { pushWslOrcadHostChatAutoName } from './wsl-orcad-host-chat-naming-push'

const advertised: readonly string[] = RUNTIME_CAPABILITIES

describe('pushWslOrcadHostChatAutoName', () => {
  it('copies the desktop auto-name switch to a current WSL host', async () => {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'wsl-ubuntu' }
    }))

    await pushWslOrcadHostChatAutoName(
      {
        environmentId: 'wsl-ubuntu',
        call,
        hostSupports: async (capability) =>
          advertised.includes(capability) ? 'supported' : 'unsupported'
      },
      () => ({ nativeChatAutoName: false, antigravityChatNaming: true }),
      []
    )

    expect(call).toHaveBeenCalledWith('settings.update', {
      nativeChatAutoName: false,
      antigravityChatNaming: true
    })
  })

  it('pushes chatNaming recipe when supported and omits it on older WSL hosts', async () => {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'wsl-ubuntu' }
    }))
    const chatNaming = {
      recipe: { agentId: 'codex' as const, commandInputTemplate: '{basePrompt}' },
      customAgentCommand: ''
    }

    await pushWslOrcadHostChatAutoName(
      {
        environmentId: 'wsl-ubuntu',
        call,
        hostSupports: async (capability) =>
          advertised.includes(capability) ? 'supported' : 'unsupported'
      },
      () => ({ nativeChatAutoName: true, antigravityChatNaming: false, chatNaming }),
      []
    )
    expect(call).toHaveBeenLastCalledWith('settings.update', {
      nativeChatAutoName: true,
      antigravityChatNaming: false,
      chatNaming
    })

    call.mockClear()
    await pushWslOrcadHostChatAutoName(
      {
        environmentId: 'wsl-ubuntu',
        call,
        hostSupports: async (capability) =>
          capability === 'settings.chat-naming.v1' ? 'unsupported' : 'supported'
      },
      () => ({ nativeChatAutoName: true, antigravityChatNaming: false, chatNaming }),
      []
    )
    expect(call).toHaveBeenLastCalledWith('settings.update', {
      nativeChatAutoName: true,
      antigravityChatNaming: false
    })
  })
})
