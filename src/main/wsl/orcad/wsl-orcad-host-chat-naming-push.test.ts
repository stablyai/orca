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
})
