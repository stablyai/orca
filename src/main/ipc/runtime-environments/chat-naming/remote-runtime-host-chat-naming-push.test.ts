import { describe, expect, it, vi } from 'vitest'
import { RUNTIME_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/protocol-version'
import {
  createRemoteRuntimeHostChatNamingPushState,
  pushRemoteRuntimeHostChatNaming,
  reconcileRemoteRuntimeHostChatNamingPush,
  serializeRemoteRuntimeHostChatNamingPushState,
  type RemoteRuntimeHostChatNamingPushState
} from './remote-runtime-host-chat-naming-push'

const advertised: readonly string[] = RUNTIME_CAPABILITIES

function namingTarget(params: unknown): boolean {
  if (
    typeof params !== 'object' ||
    params === null ||
    !('antigravityChatNaming' in params) ||
    typeof params.antigravityChatNaming !== 'boolean'
  ) {
    throw new Error('Expected a boolean chat naming setting')
  }
  return params.antigravityChatNaming
}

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
    desktop = true // a later desktop toggle still must not overwrite the host edit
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

    const push = () =>
      pushRemoteRuntimeHostChatNaming(
        {
          environmentId: 'remote-preexisting',
          call,
          readHostNaming: async () => true,
          hostSupports: async () => 'supported'
        },
        () => ({ antigravityChatNaming: false }),
        []
      )

    await push()
    expect(call).not.toHaveBeenCalled()
    await push()
    expect(call).not.toHaveBeenCalled()
  })

  it('fails visibly without sending when the host value is missing', async () => {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-unreadable' }
    }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-unreadable',
        call,
        readHostNaming: async () => undefined,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      []
    )

    expect(call).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      '[remote-hosts] Could not copy chat naming to remote-unreadable:',
      expect.any(Error)
    )
    warn.mockRestore()
  })

  it('fails visibly without sending when reading the host value errors', async () => {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-read-error' }
    }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-read-error',
        call,
        readHostNaming: async () => {
          throw new Error('settings.get failed')
        },
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      []
    )

    expect(call).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      '[remote-hosts] Could not copy chat naming to remote-read-error:',
      expect.any(Error)
    )
    warn.mockRestore()
  })

  // Restart simulation: a fresh state instance seeded from the previous one's serialized form,
  // over a fake host store that applies settings.update like a real host.
  function fakeHost(environmentId: string, initial: boolean) {
    let hostValue = initial
    let desktop = false
    const call = vi.fn(async (_method: string, params: unknown) => {
      hostValue = namingTarget(params)
      return { id: 'push', ok: true as const, result: {}, _meta: { runtimeId: environmentId } }
    })
    const pushWith = (state: RemoteRuntimeHostChatNamingPushState) => () =>
      pushRemoteRuntimeHostChatNaming(
        {
          environmentId,
          call,
          readHostNaming: async () => hostValue,
          hostSupports: async () => 'supported'
        },
        () => ({ antigravityChatNaming: desktop }),
        [],
        state
      )
    return {
      call,
      pushWith,
      setHostValue: (value: boolean) => {
        hostValue = value
      },
      setDesktop: (value: boolean) => {
        desktop = value
      }
    }
  }

  it('follows a later toggle after restart when this desktop pushed true', async () => {
    const host = fakeHost('remote-restart-pushed-true', false)
    host.setDesktop(true)
    const before = createRemoteRuntimeHostChatNamingPushState()
    await host.pushWith(before)()
    expect(host.call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: true })

    const after = createRemoteRuntimeHostChatNamingPushState(
      serializeRemoteRuntimeHostChatNamingPushState(before)
    )
    host.call.mockClear()
    host.setDesktop(false)
    await host.pushWith(after)()
    expect(host.call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: false })
  })

  it('keeps a per-host false edit after restart and stays divergent', async () => {
    const host = fakeHost('remote-restart-per-host-false', false)
    host.setDesktop(true)
    const before = createRemoteRuntimeHostChatNamingPushState()
    await host.pushWith(before)()

    host.setHostValue(false) // edited on the host, then this desktop restarts
    const after = createRemoteRuntimeHostChatNamingPushState(
      serializeRemoteRuntimeHostChatNamingPushState(before)
    )
    host.call.mockClear()
    await host.pushWith(after)()
    expect(host.call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(after)).toEqual({
      'remote-restart-per-host-false': { snapshot: false, divergent: true, uncertain: true }
    })

    const revived = createRemoteRuntimeHostChatNamingPushState(
      serializeRemoteRuntimeHostChatNamingPushState(after)
    )
    host.setDesktop(false)
    await host.pushWith(revived)()
    expect(host.call).not.toHaveBeenCalled()
  })

  it('keeps a first-contact false snapshot eligible after restart', async () => {
    const host = fakeHost('remote-restart-first-contact-false', false)
    const before = createRemoteRuntimeHostChatNamingPushState()
    await host.pushWith(before)()
    expect(serializeRemoteRuntimeHostChatNamingPushState(before)).toEqual({
      'remote-restart-first-contact-false': { snapshot: false }
    })

    const after = createRemoteRuntimeHostChatNamingPushState(
      serializeRemoteRuntimeHostChatNamingPushState(before)
    )
    host.call.mockClear()
    host.setDesktop(true)
    await host.pushWith(after)()
    expect(host.call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: true })
  })

  it('still pushes to an unchanged host after restart', async () => {
    const host = fakeHost('remote-restart-unchanged', false)
    host.setDesktop(true)
    const before = createRemoteRuntimeHostChatNamingPushState()
    await host.pushWith(before)()

    const after = createRemoteRuntimeHostChatNamingPushState(
      serializeRemoteRuntimeHostChatNamingPushState(before)
    )
    host.call.mockClear()
    await host.pushWith(after)()
    expect(host.call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: true })
    host.call.mockClear()
    host.setDesktop(false)
    await host.pushWith(after)()
    expect(host.call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: false })
  })

  // A host whose update response is lost: the fake applies (or not) and then throws once.
  function timeoutHost(environmentId: string, initial: boolean, applyBeforeThrow: boolean) {
    let hostValue = initial
    let desktop = false
    let failNextUpdate = true
    const call = vi.fn(async (_method: string, params: unknown) => {
      const target = namingTarget(params)
      if (failNextUpdate) {
        failNextUpdate = false
        if (applyBeforeThrow) {
          hostValue = target
        }
        throw new Error('update timed out')
      }
      hostValue = target
      return { id: 'push', ok: true as const, result: {}, _meta: { runtimeId: environmentId } }
    })
    const pushWith = (state: RemoteRuntimeHostChatNamingPushState) => () =>
      pushRemoteRuntimeHostChatNaming(
        {
          environmentId,
          call,
          readHostNaming: async () => hostValue,
          hostSupports: async () => 'supported'
        },
        () => ({ antigravityChatNaming: desktop }),
        [],
        state
      )
    return {
      call,
      pushWith,
      getHostValue: () => hostValue,
      setHostValue: (value: boolean) => {
        hostValue = value
      },
      setDesktop: (value: boolean) => {
        desktop = value
      },
      allowUpdates: () => {
        failNextUpdate = false
      }
    }
  }

  it('pauses an applied update whose response timed out until the host returns to the agreed value', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const host = timeoutHost('remote-timeout-applied', false, true)
    host.setDesktop(true)
    const before = createRemoteRuntimeHostChatNamingPushState()
    await host.pushWith(before)()
    expect(serializeRemoteRuntimeHostChatNamingPushState(before)).toEqual({
      'remote-timeout-applied': { pending: true, uncertain: true }
    })

    const after = createRemoteRuntimeHostChatNamingPushState(
      serializeRemoteRuntimeHostChatNamingPushState(before)
    )
    host.call.mockClear()
    await host.pushWith(after)()
    expect(host.call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(after)).toEqual({
      'remote-timeout-applied': { pending: true, uncertain: true }
    })

    host.setHostValue(false) // host returns to the agreed fallback value
    await host.pushWith(after)()
    expect(host.call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: true })
    expect(serializeRemoteRuntimeHostChatNamingPushState(after)).toEqual({
      'remote-timeout-applied': { snapshot: true, previousSnapshot: false }
    })
    warn.mockRestore()
  })

  it('retries an update that timed out before the host applied it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const host = timeoutHost('remote-timeout-not-applied', false, false)
    host.setDesktop(true)
    const state = createRemoteRuntimeHostChatNamingPushState()
    await host.pushWith(state)()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-timeout-not-applied': { pending: true, uncertain: true }
    })

    await host.pushWith(state)()
    expect(host.call).toHaveBeenCalledTimes(2)
    expect(host.call).toHaveBeenLastCalledWith('settings.update', {
      antigravityChatNaming: true
    })
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-timeout-not-applied': { snapshot: true, previousSnapshot: false }
    })
    warn.mockRestore()
  })

  it('adopts a divergent host edit made while an intent was pending', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const host = timeoutHost('remote-timeout-divergent', false, true)
    const state = createRemoteRuntimeHostChatNamingPushState()
    await host.pushWith(state)()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-timeout-divergent': { pending: false, uncertain: true }
    })

    host.setHostValue(true) // edited on the host before the retry reconciles
    host.call.mockClear()
    await host.pushWith(state)()
    expect(host.call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-timeout-divergent': { snapshot: true, divergent: true }
    })
    warn.mockRestore()
  })

  it('does not confirm an uncertain push when the host was independently edited to the pending value', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const host = timeoutHost('remote-timeout-ambiguous', false, false)
    host.setDesktop(true)
    const state = createRemoteRuntimeHostChatNamingPushState()
    await host.pushWith(state)()

    host.setHostValue(true) // independent per-host edit to the pending target
    host.call.mockClear()
    await host.pushWith(state)()
    expect(host.call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-timeout-ambiguous': { pending: true, uncertain: true }
    })

    host.setDesktop(false) // a later desktop toggle must not overwrite the possible edit
    await host.pushWith(state)()
    expect(host.call).not.toHaveBeenCalled()

    host.setHostValue(false) // host returns to the agreed fallback value: sync resumes
    await host.pushWith(state)()
    expect(host.call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: false })
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-timeout-ambiguous': { snapshot: false }
    })
    warn.mockRestore()
  })

  it('does not issue the update when the pending intent cannot be persisted', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-unpersisted' }
    }))
    const state = createRemoteRuntimeHostChatNamingPushState()
    state.persist = async () => {
      throw new Error('disk full')
    }

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-unpersisted',
        call,
        readHostNaming: async () => false,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      [],
      state
    )

    expect(call).not.toHaveBeenCalled()
    // No update was sent, so no intent may linger; the unsent change is surfaced for retry instead.
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-unpersisted': { unsent: true }
    })
    expect(warn).toHaveBeenCalledWith(
      '[remote-hosts] Could not copy chat naming to remote-unpersisted:',
      expect.any(Error)
    )
    warn.mockRestore()
  })

  it('awaits the durable persist before issuing the update', async () => {
    const order: string[] = []
    const call = vi.fn(async () => {
      order.push('rpc')
      return { id: 'push', ok: true as const, result: {}, _meta: { runtimeId: 'remote-durable' } }
    })
    const state = createRemoteRuntimeHostChatNamingPushState()
    state.persist = async () => {
      order.push('persist-start')
      await Promise.resolve()
      order.push('persist-end')
    }

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-durable',
        call,
        readHostNaming: async () => false,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      [],
      state
    )

    expect(order).toEqual(['persist-start', 'persist-end', 'rpc', 'persist-start', 'persist-end'])
  })

  it('serializes reconcile behind an in-flight push to the same host', async () => {
    const events: string[] = []
    let hostValue = false
    let releaseUpdate: (() => void) | undefined
    const updateGate = new Promise<void>((resolve) => {
      releaseUpdate = resolve
    })
    const call = vi.fn(async (_method: string, params: unknown) => {
      events.push('rpc-start')
      await updateGate
      hostValue = namingTarget(params)
      events.push('rpc-end')
      return {
        id: 'push',
        ok: true as const,
        result: {},
        _meta: { runtimeId: 'remote-serialized' }
      }
    })
    const state = createRemoteRuntimeHostChatNamingPushState()
    const pushPromise = pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-serialized',
        call,
        readHostNaming: async () => hostValue,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      [],
      state
    )
    await vi.waitFor(() => expect(events).toContain('rpc-start'))

    const reconcilePromise = reconcileRemoteRuntimeHostChatNamingPush(
      {
        environmentId: 'remote-serialized',
        call,
        readHostNaming: async () => hostValue,
        hostSupports: async () => {
          events.push('reconcile-capability')
          return 'supported'
        }
      },
      () => ({ antigravityChatNaming: true }),
      state
    )
    await Promise.resolve()
    await Promise.resolve()
    expect(events).not.toContain('reconcile-capability')

    releaseUpdate?.()
    await pushPromise
    await reconcilePromise
    expect(events.indexOf('reconcile-capability')).toBeGreaterThan(events.indexOf('rpc-end'))
  })

  it('promotes a crash-loaded pending intent to uncertain for publishing', () => {
    const state = createRemoteRuntimeHostChatNamingPushState({
      'remote-crashed': { pending: true }
    })
    expect(state.uncertainHosts.has('remote-crashed')).toBe(true)
    expect(state.promotedUncertainHosts).toEqual(['remote-crashed'])
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-crashed': { pending: true, uncertain: true }
    })
  })

  it('does not promote an already-uncertain or clean loaded state', () => {
    const already = createRemoteRuntimeHostChatNamingPushState({
      'remote-crashed': { pending: true, uncertain: true },
      'remote-clean': { snapshot: true }
    })
    expect(already.promotedUncertainHosts).toEqual([])
    expect(already.uncertainHosts.has('remote-crashed')).toBe(true)
    expect(already.uncertainHosts.has('remote-clean')).toBe(false)
  })

  it('keeps the intent uncertain when the post-ack flush fails, and a retry does not auto-clear the pause', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let hostValue = false
    const call = vi.fn(async (_method: string, params: unknown) => {
      hostValue = namingTarget(params)
      return {
        id: 'push',
        ok: true as const,
        result: {},
        _meta: { runtimeId: 'remote-ack-flush' }
      }
    })
    let persistCalls = 0
    const state = createRemoteRuntimeHostChatNamingPushState()
    state.persist = async () => {
      persistCalls += 1
      if (persistCalls === 2) {
        throw new Error('flush failed')
      }
    }
    const pushWith = (forState: RemoteRuntimeHostChatNamingPushState) =>
      pushRemoteRuntimeHostChatNaming(
        {
          environmentId: 'remote-ack-flush',
          call,
          readHostNaming: async () => hostValue,
          hostSupports: async () => 'supported'
        },
        () => ({ antigravityChatNaming: true }),
        [],
        forState
      )
    const push = () => pushWith(state)

    await push()
    expect(hostValue).toBe(true)
    // The tentative snapshot is restored, so the pause matches a restart from the durable
    // pending record instead of the acknowledged value looking already agreed.
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-ack-flush': { pending: true, uncertain: true }
    })

    const revived = createRemoteRuntimeHostChatNamingPushState(
      serializeRemoteRuntimeHostChatNamingPushState(state)
    )
    revived.persist = state.persist
    call.mockClear()
    await pushWith(revived)
    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(revived)).toEqual({
      'remote-ack-flush': { pending: true, uncertain: true }
    })

    await push()
    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-ack-flush': { pending: true, uncertain: true }
    })

    await reconcileRemoteRuntimeHostChatNamingPush(
      {
        environmentId: 'remote-ack-flush',
        call,
        readHostNaming: async () => hostValue,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      state
    )
    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-ack-flush': { snapshot: true, previousSnapshot: false }
    })
    warn.mockRestore()
  })

  it('resync accepts the host value when the user reconciles a paused host', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const host = timeoutHost('remote-reconcile-accept', false, false)
    host.setDesktop(true)
    const state = createRemoteRuntimeHostChatNamingPushState()
    await host.pushWith(state)()
    host.setHostValue(true) // host now differs from the agreed fallback, matching the pending target

    host.call.mockClear()
    await reconcileRemoteRuntimeHostChatNamingPush(
      {
        environmentId: 'remote-reconcile-accept',
        call: host.call,
        readHostNaming: async () => host.getHostValue(),
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: false }),
      state
    )
    expect(host.call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-reconcile-accept': { snapshot: true, previousSnapshot: false }
    })

    host.setDesktop(false)
    await host.pushWith(state)()
    expect(host.call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: false })
    warn.mockRestore()
  })

  it('resync resumes pushing when the host returned to the agreed value', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const host = timeoutHost('remote-reconcile-resume', false, true)
    host.setDesktop(true)
    const state = createRemoteRuntimeHostChatNamingPushState()
    await host.pushWith(state)()
    host.setHostValue(false)

    host.call.mockClear()
    await reconcileRemoteRuntimeHostChatNamingPush(
      {
        environmentId: 'remote-reconcile-resume',
        call: host.call,
        readHostNaming: async () => host.getHostValue(),
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      state
    )
    expect(host.call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: true })
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-reconcile-resume': { snapshot: true, previousSnapshot: false }
    })
    warn.mockRestore()
  })
})
