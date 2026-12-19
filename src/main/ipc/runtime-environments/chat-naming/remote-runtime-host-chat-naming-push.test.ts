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
        readHostNaming: async () => false,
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
        readHostNaming: async () => false,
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
        readHostNaming: async () => false,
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

  it('keeps a per-host edit on reconnect instead of overwriting it', async () => {
    let hostValue: boolean | undefined = false
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-reconnect' }
    }))
    const push = () =>
      pushRemoteRuntimeHostChatNaming(
        {
          environmentId: 'remote-reconnect',
          call,
          readHostNaming: async () => hostValue,
          hostSupports: async () => 'supported'
        },
        () => ({ antigravityChatNaming: false }),
        []
      )

    await push()
    expect(call).toHaveBeenCalledTimes(1)
    call.mockClear()
    hostValue = true // edited in Settings on the host itself
    await push()
    expect(call).not.toHaveBeenCalled()
  })

  it('does not overwrite a divergent host value on a desktop change', async () => {
    let hostValue: boolean | undefined = false
    let desktop = true
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-desktop-change' }
    }))
    const push = () =>
      pushRemoteRuntimeHostChatNaming(
        {
          environmentId: 'remote-desktop-change',
          call,
          readHostNaming: async () => hostValue,
          hostSupports: async () => 'supported'
        },
        () => ({ antigravityChatNaming: desktop }),
        []
      )

    await push()
    expect(call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: true })
    call.mockClear()
    hostValue = false // per-host edit
    desktop = false // desktop toggle
    await push()
    expect(call).not.toHaveBeenCalled()
  })

  it('still pushes to an unchanged host on reconnect and on change', async () => {
    let desktop = false
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-unchanged' }
    }))
    const push = () =>
      pushRemoteRuntimeHostChatNaming(
        {
          environmentId: 'remote-unchanged',
          call,
          readHostNaming: async () => false,
          hostSupports: async () => 'supported'
        },
        () => ({ antigravityChatNaming: desktop }),
        []
      )

    await push()
    expect(call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: false })
    call.mockClear()
    await push()
    expect(call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: false })
    call.mockClear()
    desktop = true
    await push()
    expect(call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: true })
  })

  it('adopts a pre-existing per-host edit instead of overwriting it', async () => {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-preexisting' }
    }))

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-preexisting',
        call,
        readHostNaming: async () => true,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: false }),
      []
    )

    expect(call).not.toHaveBeenCalled()
  })
})
