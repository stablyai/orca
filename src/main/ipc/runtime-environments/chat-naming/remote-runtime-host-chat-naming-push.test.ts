import { describe, expect, it, vi } from 'vitest'
import { RUNTIME_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/protocol-version'
import { pushRemoteRuntimeHostChatNaming } from './remote-runtime-host-chat-naming-push'

const advertised: readonly string[] = RUNTIME_CAPABILITIES

describe('pushRemoteRuntimeHostChatNaming', () => {
  it('copies the desktop Antigravity naming switch to a current remote host', async () => {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-ubuntu' }
    }))

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-ubuntu',
        call,
        hostSupports: async (capability) =>
          advertised.includes(capability) ? 'supported' : 'unsupported'
      },
      () => ({ antigravityChatNaming: true }),
      []
    )

    expect(call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: true })
  })

  it('omits the key for a host that does not support it', async () => {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-old' }
    }))

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-old',
        call,
        hostSupports: async () => 'unsupported'
      },
      () => ({ antigravityChatNaming: true }),
      []
    )

    expect(call).not.toHaveBeenCalled()
  })

  it('fails visibly without sending when capabilities are unknown', async () => {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-unknown' }
    }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-unknown',
        call,
        hostSupports: async () => 'unknown'
      },
      () => ({ antigravityChatNaming: true }),
      []
    )

    expect(call).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      '[remote-hosts] Could not copy chat naming to remote-unknown:',
      expect.any(Error)
    )
    warn.mockRestore()
  })
})
