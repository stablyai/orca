import { describe, expect, it, vi } from 'vitest'
import {
  createRemoteRuntimeHostChatNamingPushState,
  pushRemoteRuntimeHostChatNaming,
  reconcileRemoteRuntimeHostChatNamingPush,
  serializeRemoteRuntimeHostChatNamingPushState
} from './remote-runtime-host-chat-naming-push'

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

describe('chat naming push recovery and pairing binding', () => {
  it('does not pause a retry when a host edit matches the target whose pre-RPC flush failed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let hostValue = false
    let canPersist = false
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-pre-rpc-flush' }
    }))
    const state = createRemoteRuntimeHostChatNamingPushState()
    state.persist = async () => {
      if (!canPersist) {
        throw new Error('disk full')
      }
    }
    const push = () =>
      pushRemoteRuntimeHostChatNaming(
        {
          environmentId: 'remote-pre-rpc-flush',
          call,
          readHostNaming: async () => hostValue,
          hostSupports: async () => 'supported'
        },
        () => ({ antigravityChatNaming: true }),
        [],
        state
      )

    await push()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({})

    hostValue = true // independent per-host edit to the target that never became durable
    canPersist = true
    await push()
    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-pre-rpc-flush': { snapshot: true, divergent: true }
    })
    warn.mockRestore()
  })

  // A resync whose settlement flush fails must keep the pause (and its retry action) intact.
  function failingResync(
    environmentId: string,
    initial: { snapshot?: boolean; pending?: boolean; uncertain?: boolean },
    hostValue: boolean
  ) {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: environmentId }
    }))
    const state = createRemoteRuntimeHostChatNamingPushState({ [environmentId]: initial })
    state.persist = async () => {
      throw new Error('flush failed')
    }
    const reconcile = () =>
      reconcileRemoteRuntimeHostChatNamingPush(
        {
          environmentId,
          call,
          readHostNaming: async () => hostValue,
          hostSupports: async () => 'supported'
        },
        () => ({ antigravityChatNaming: true }),
        state
      )
    return { call, state, reconcile }
  }

  it('keeps the pause when a resync flush fails on the agreed-value branch', async () => {
    const { call, state, reconcile } = failingResync(
      'remote-resync-agreed-flush',
      { snapshot: false, pending: true, uncertain: true },
      false
    )
    await expect(reconcile()).rejects.toThrow('flush failed')
    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-resync-agreed-flush': { snapshot: false, pending: true, uncertain: true }
    })
  })

  it('keeps the pause when a resync flush fails accepting the pending host value', async () => {
    const { call, state, reconcile } = failingResync(
      'remote-resync-accept-flush',
      { snapshot: false, pending: true, uncertain: true },
      true
    )
    await expect(reconcile()).rejects.toThrow('flush failed')
    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-resync-accept-flush': { snapshot: false, pending: true, uncertain: true }
    })
  })

  it('keeps the pause when a resync flush fails adopting a divergent host value', async () => {
    const { call, state, reconcile } = failingResync(
      'remote-resync-divergent-flush',
      { snapshot: false, pending: false, uncertain: true },
      true
    )
    await expect(reconcile()).rejects.toThrow('flush failed')
    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-resync-divergent-flush': { snapshot: false, pending: false, uncertain: true }
    })
  })

  it('does not let a predecessor divergence suppress sync for a re-paired host', async () => {
    let hostValue = false
    const call = vi.fn(async (_method: string, params: unknown) => {
      hostValue = namingTarget(params)
      return {
        id: 'push',
        ok: true as const,
        result: {},
        _meta: { runtimeId: 'remote-repaired-divergent' }
      }
    })
    const state = createRemoteRuntimeHostChatNamingPushState({
      'remote-repaired-divergent': { snapshot: false, divergent: true, pairingRevision: 1 }
    })

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-repaired-divergent',
        pairingRevision: 2,
        call,
        readHostNaming: async () => hostValue,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      [],
      state
    )

    expect(call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: true })
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-repaired-divergent': { snapshot: true, pairingRevision: 2 }
    })
  })

  it('does not settle a predecessor pending intent with the replacement host value', async () => {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-repaired-pending' }
    }))
    const state = createRemoteRuntimeHostChatNamingPushState({
      'remote-repaired-pending': {
        snapshot: false,
        pending: true,
        uncertain: true,
        pairingRevision: 1
      }
    })

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-repaired-pending',
        pairingRevision: 2,
        call,
        readHostNaming: async () => true,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      [],
      state
    )

    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-repaired-pending': { snapshot: true, divergent: true, pairingRevision: 2 }
    })
  })

  it('adopts a legacy unbound pending entry under the first pairing-bound attempt', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let hostValue = false
    const call = vi.fn(async (_method: string, params: unknown) => {
      hostValue = namingTarget(params)
      return {
        id: 'push',
        ok: true as const,
        result: {},
        _meta: { runtimeId: 'remote-legacy-pending' }
      }
    })
    const state = createRemoteRuntimeHostChatNamingPushState({
      'remote-legacy-pending': { snapshot: false, pending: true }
    })
    expect(state.uncertainHosts.has('remote-legacy-pending')).toBe(true)

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-legacy-pending',
        pairingRevision: 3,
        call,
        readHostNaming: async () => hostValue,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      [],
      state
    )

    expect(call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: true })
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-legacy-pending': { snapshot: true, pairingRevision: 3 }
    })
    warn.mockRestore()
  })

  it('adopts a legacy unbound divergence instead of discarding the recovery journal', async () => {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-legacy-divergent' }
    }))
    const state = createRemoteRuntimeHostChatNamingPushState({
      'remote-legacy-divergent': { snapshot: true, divergent: true }
    })

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-legacy-divergent',
        pairingRevision: 3,
        call,
        readHostNaming: async () => false,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: false }),
      [],
      state
    )

    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-legacy-divergent': { snapshot: true, divergent: true, pairingRevision: 3 }
    })
  })

  it('does not settle when the transport refuses a write after a re-pair', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let hostValue = false
    const call = vi.fn(async (_method: string, params: unknown) => {
      hostValue = namingTarget(params)
      return {
        id: 'settings.update',
        ok: false as const,
        error: {
          code: 'runtime_environment_changed',
          message: 'Runtime environment pairing changed; refresh and try again'
        },
        _meta: { runtimeId: 'remote-repaired-refused' }
      }
    })
    const state = createRemoteRuntimeHostChatNamingPushState({
      'remote-repaired-refused': { snapshot: false, pairingRevision: 1 }
    })
    const pushWith = (pairingRevision: number, value: boolean) =>
      pushRemoteRuntimeHostChatNaming(
        {
          environmentId: 'remote-repaired-refused',
          pairingRevision,
          call,
          readHostNaming: async () => value,
          hostSupports: async () => 'supported'
        },
        () => ({ antigravityChatNaming: true }),
        [],
        state
      )

    await pushWith(1, false)
    expect(hostValue).toBe(true)
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-repaired-refused': {
        snapshot: false,
        pending: true,
        uncertain: true,
        pairingRevision: 1
      }
    })

    call.mockClear()
    await pushWith(2, true)
    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-repaired-refused': { snapshot: true, divergent: true, pairingRevision: 2 }
    })
    warn.mockRestore()
  })

  it('does not settle a predecessor pending intent when resyncing under a new pairing', async () => {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-repaired-reconcile' }
    }))
    const state = createRemoteRuntimeHostChatNamingPushState({
      'remote-repaired-reconcile': {
        snapshot: false,
        pending: true,
        uncertain: true,
        pairingRevision: 1
      }
    })

    await reconcileRemoteRuntimeHostChatNamingPush(
      {
        environmentId: 'remote-repaired-reconcile',
        pairingRevision: 2,
        call,
        readHostNaming: async () => true,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      state
    )

    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-repaired-reconcile': { snapshot: true, divergent: true, pairingRevision: 2 }
    })
  })

  it('does not roll back a newer snapshot when the intent flush fails after a concurrent write', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-intent-race' }
    }))
    const state = createRemoteRuntimeHostChatNamingPushState()
    state.persist = async () => {
      state.snapshots.set('remote-intent-race', true)
      throw new Error('flush failed')
    }

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-intent-race',
        call,
        readHostNaming: async () => false,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      [],
      state
    )

    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-intent-race': { snapshot: true, pending: true }
    })
    warn.mockRestore()
  })

  it('does not restore a resync snapshot over a concurrent write when its flush fails', async () => {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-resync-race' }
    }))
    const state = createRemoteRuntimeHostChatNamingPushState({
      'remote-resync-race': { snapshot: false, pending: true, uncertain: true }
    })
    state.persist = async () => {
      state.pendingIntents.set('remote-resync-race', false)
      throw new Error('flush failed')
    }

    await expect(
      reconcileRemoteRuntimeHostChatNamingPush(
        {
          environmentId: 'remote-resync-race',
          call,
          readHostNaming: async () => true,
          hostSupports: async () => 'supported'
        },
        () => ({ antigravityChatNaming: true }),
        state
      )
    ).rejects.toThrow('flush failed')
    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-resync-race': { snapshot: false, pending: false, uncertain: true }
    })
  })

  it('does not restore over a concurrent write when the post-ack flush fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let hostValue = false
    let persistCalls = 0
    const call = vi.fn(async (_method: string, params: unknown) => {
      hostValue = namingTarget(params)
      return {
        id: 'push',
        ok: true as const,
        result: {},
        _meta: { runtimeId: 'remote-settlement-race' }
      }
    })
    const state = createRemoteRuntimeHostChatNamingPushState()
    state.persist = async () => {
      persistCalls += 1
      if (persistCalls === 2) {
        state.divergentHosts.add('remote-settlement-race')
        throw new Error('flush failed')
      }
    }

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-settlement-race',
        call,
        readHostNaming: async () => hostValue,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      [],
      state
    )

    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-settlement-race': { pending: true, divergent: true }
    })
    warn.mockRestore()
  })

  it('keeps the journal when the pairing revision is unchanged', async () => {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-same-pairing' }
    }))
    const state = createRemoteRuntimeHostChatNamingPushState({
      'remote-same-pairing': { snapshot: false, divergent: true, pairingRevision: 2 }
    })

    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-same-pairing',
        pairingRevision: 2,
        call,
        readHostNaming: async () => false,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      [],
      state
    )

    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-same-pairing': { snapshot: false, divergent: true, pairingRevision: 2 }
    })
  })
  it('keeps the replacement pairing pause when stale queued work runs', async () => {
    const journal = {
      host: { snapshot: false, pending: true, uncertain: true, pairingRevision: 2 }
    }
    const state = createRemoteRuntimeHostChatNamingPushState(journal)
    const push = {
      environmentId: 'host',
      pairingRevision: 1,
      isReadyPairing: async () => false,
      hostSupports: async () => 'unsupported' as const,
      readHostNaming: async () => false,
      call: async (): Promise<never> => {
        throw new Error('unexpected write')
      }
    }
    const read = () => ({ antigravityChatNaming: true })
    await pushRemoteRuntimeHostChatNaming(push, read, [], state)
    await expect(reconcileRemoteRuntimeHostChatNamingPush(push, read, state)).rejects.toThrow()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual(journal)
  })
  it('rebuilds a settlement when another host publishes during the write', async () => {
    const { state, reconcile } = failingResync(
      'a',
      { snapshot: false, pending: true, uncertain: true },
      true
    )
    let durable
    state.persist = async (next) => {
      if (!state.snapshots.has('b')) {
        state.snapshots.set('b', true)
        durable = serializeRemoteRuntimeHostChatNamingPushState(state)
      } else {
        durable = next
      }
    }
    await reconcile()
    expect(durable).toEqual({ a: { snapshot: true }, b: { snapshot: true } })
  })

  it('retains a retry action when the resumed push cannot save its intent', async () => {
    const { state, reconcile } = failingResync(
      'a',
      { snapshot: false, pending: true, uncertain: true },
      false
    )
    state.persist = async (next) => {
      if (!next) {
        throw new Error('intent refused')
      }
    }
    await expect(reconcile()).rejects.toThrow('intent refused')
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      a: { snapshot: false, uncertain: true }
    })
  })
})
