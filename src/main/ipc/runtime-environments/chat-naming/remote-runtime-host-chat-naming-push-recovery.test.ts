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
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-pre-rpc-flush': { unsent: true }
    })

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
      'remote-repaired-divergent': { snapshot: true, previousSnapshot: false, pairingRevision: 2 }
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

  it('keeps a legacy pause across restart without accepting the previous host’s target', async () => {
    const state = createRemoteRuntimeHostChatNamingPushState({
      host: { snapshot: false, pending: true }
    })
    const push = {
      environmentId: 'host',
      pairingRevision: 3,
      call: async (): Promise<never> => {
        throw new Error('unexpected write')
      },
      readHostNaming: async () => true,
      hostSupports: async () => 'supported' as const
    }
    const read = () => ({ antigravityChatNaming: false })
    await pushRemoteRuntimeHostChatNaming(push, read, [], state)
    const persisted = serializeRemoteRuntimeHostChatNamingPushState(state)
    expect(persisted).toEqual({ host: { uncertain: true, pairingRevision: 3 } })
    const restarted = createRemoteRuntimeHostChatNamingPushState(persisted)
    await pushRemoteRuntimeHostChatNaming(push, read, [], restarted)
    expect(serializeRemoteRuntimeHostChatNamingPushState(restarted)).toEqual(persisted)
    await reconcileRemoteRuntimeHostChatNamingPush(push, read, restarted)
    expect(serializeRemoteRuntimeHostChatNamingPushState(restarted)).toEqual({
      host: { snapshot: true, previousSnapshot: false, divergent: true, pairingRevision: 3 }
    })
  })

  it('starts fresh instead of carrying an unversioned divergence to the current pairing', async () => {
    const state = createRemoteRuntimeHostChatNamingPushState({
      host: { snapshot: true, divergent: true }
    })
    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'host',
        pairingRevision: 3,
        call: async () => ({
          id: 'push',
          ok: true as const,
          result: {},
          _meta: { runtimeId: 'host' }
        }),
        readHostNaming: async () => false,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: false }),
      [],
      state
    )
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      host: { snapshot: false, pairingRevision: 3 }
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
    expect(durable).toEqual({
      a: { snapshot: true, previousSnapshot: false },
      b: { snapshot: true }
    })
  })

  it('retries when another host publishes and rolls back during settlement', async () => {
    const { state, reconcile } = failingResync(
      'a',
      { snapshot: false, pending: true, uncertain: true },
      true
    )
    let durable
    state.persist = async (next) => {
      if (!durable) {
        state.snapshots.set('b', true)
        state.onChange?.()
        state.snapshots.delete('b')
        state.onChange?.()
        durable = serializeRemoteRuntimeHostChatNamingPushState(state)
      } else {
        durable = next
      }
    }
    await reconcile()
    expect(durable).toEqual({ a: { snapshot: true, previousSnapshot: false } })
  })

  it('sends only the newer value when a push is superseded during its intent flush', async () => {
    const state = createRemoteRuntimeHostChatNamingPushState()
    const sent: boolean[] = []
    let newer: Promise<void> | undefined
    const push = {
      environmentId: 'superseded',
      hostSupports: async () => 'supported' as const,
      readHostNaming: async () => sent.at(-1) ?? false,
      call: async (_method: string, params: unknown) => {
        sent.push(namingTarget(params))
        return { id: 'push', ok: true as const, result: {}, _meta: { runtimeId: 'superseded' } }
      }
    }
    state.persist = async () => {
      newer ??= pushRemoteRuntimeHostChatNaming(
        push,
        () => ({ antigravityChatNaming: false }),
        [],
        state
      )
    }
    await pushRemoteRuntimeHostChatNaming(push, () => ({ antigravityChatNaming: true }), [], state)
    await newer
    expect(sent).toEqual([false])
  })

  it('keeps the original paused intent when an automatic replacement cannot be saved', async () => {
    const journal = {
      host: { snapshot: false, pending: true, uncertain: true, pairingRevision: 3 }
    }
    const state = createRemoteRuntimeHostChatNamingPushState(journal)
    let stagedTarget: boolean | undefined
    state.persist = async () => {
      stagedTarget = state.pendingIntents.get('host')
      throw new Error('intent refused')
    }
    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'host',
        pairingRevision: 3,
        hostSupports: async () => 'supported',
        readHostNaming: async () => false,
        call: async () => {
          throw new Error('unexpected write')
        }
      },
      () => ({ antigravityChatNaming: false }),
      [],
      state
    )
    expect(stagedTarget).toBe(false)
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual(journal)
  })

  it('retains a retry action when the resumed push cannot save its intent', async () => {
    const { state, reconcile } = failingResync(
      'a',
      { snapshot: false, pending: true, uncertain: true },
      false
    )
    let durable
    state.persist = async (next) => {
      durable = next ?? durable
      if (!next) {
        throw new Error('intent refused')
      }
    }
    await expect(reconcile()).rejects.toThrow('intent refused')
    expect(durable).toEqual({ a: { snapshot: false, uncertain: true } })
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      a: { snapshot: false, uncertain: true }
    })
  })

  it('pauses a host that returns to the pre-push value after an acknowledged flip, until resync', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let hostValue = true
    let desktop = true
    const call = vi.fn(async (_method: string, params: unknown) => {
      hostValue = namingTarget(params)
      return { id: 'push', ok: true as const, result: {}, _meta: { runtimeId: 'remote-rollback' } }
    })
    const pushWith = (forState: ReturnType<typeof createRemoteRuntimeHostChatNamingPushState>) =>
      pushRemoteRuntimeHostChatNaming(
        {
          environmentId: 'remote-rollback',
          call,
          readHostNaming: async () => hostValue,
          hostSupports: async () => 'supported' as const
        },
        () => ({ antigravityChatNaming: desktop }),
        [],
        forState
      )
    const before = createRemoteRuntimeHostChatNamingPushState({
      'remote-rollback': { snapshot: true }
    })
    desktop = false
    await pushWith(before)
    expect(serializeRemoteRuntimeHostChatNamingPushState(before)).toEqual({
      'remote-rollback': { snapshot: false, previousSnapshot: true }
    })

    // The host restarts from its older saved value; this desktop also restarts.
    const after = createRemoteRuntimeHostChatNamingPushState(
      serializeRemoteRuntimeHostChatNamingPushState(before)
    )
    hostValue = true
    call.mockClear()
    await pushWith(after)
    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(after)).toEqual({
      'remote-rollback': { snapshot: true, divergent: true, uncertain: true }
    })

    await reconcileRemoteRuntimeHostChatNamingPush(
      {
        environmentId: 'remote-rollback',
        call,
        readHostNaming: async () => hostValue,
        hostSupports: async () => 'supported' as const
      },
      () => ({ antigravityChatNaming: desktop }),
      after
    )
    // Resync acknowledges the pause by accepting the host value; it never overwrites a divergent host.
    expect(call).not.toHaveBeenCalled()
    expect(hostValue).toBe(true)
    expect(serializeRemoteRuntimeHostChatNamingPushState(after)).toEqual({
      'remote-rollback': { snapshot: true, divergent: true }
    })
    warn.mockRestore()
  })

  it('surfaces an unsent desktop opt-out separately from an uncertain outcome, and resync sends it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let hostValue = true
    let canPersist = false
    const call = vi.fn(async (_method: string, params: unknown) => {
      hostValue = namingTarget(params)
      return { id: 'push', ok: true as const, result: {}, _meta: { runtimeId: 'remote-unsent' } }
    })
    const state = createRemoteRuntimeHostChatNamingPushState({
      'remote-unsent': { snapshot: true }
    })
    state.persist = async () => {
      if (!canPersist) {
        throw new Error('intent refused')
      }
    }
    const push = {
      environmentId: 'remote-unsent',
      call,
      readHostNaming: async () => hostValue,
      hostSupports: async () => 'supported' as const
    }
    const read = () => ({ antigravityChatNaming: false })

    await pushRemoteRuntimeHostChatNaming(push, read, [], state)
    expect(call).not.toHaveBeenCalled()
    expect(state.uncertainHosts.has('remote-unsent')).toBe(false)
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-unsent': { snapshot: true, unsent: true }
    })

    // The unsent marker survives a restart of this desktop's journal.
    const restarted = createRemoteRuntimeHostChatNamingPushState(
      serializeRemoteRuntimeHostChatNamingPushState(state)
    )
    expect(restarted.unsentHosts.has('remote-unsent')).toBe(true)
    expect(serializeRemoteRuntimeHostChatNamingPushState(restarted)).toEqual({
      'remote-unsent': { snapshot: true, unsent: true }
    })

    canPersist = true
    await reconcileRemoteRuntimeHostChatNamingPush(push, read, restarted)
    expect(call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: false })
    expect(hostValue).toBe(false)
    expect(serializeRemoteRuntimeHostChatNamingPushState(restarted)).toEqual({
      'remote-unsent': { snapshot: false, previousSnapshot: true }
    })
    warn.mockRestore()
  })

  it('pauses a pending-intent host read at the pre-flip value instead of settling it as an edit', async () => {
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-pending-rollback' }
    }))
    const state = createRemoteRuntimeHostChatNamingPushState({
      'remote-pending-rollback': { snapshot: false, previousSnapshot: true, pending: false }
    })
    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-pending-rollback',
        call,
        readHostNaming: async () => true,
        hostSupports: async () => 'supported' as const
      },
      () => ({ antigravityChatNaming: true }),
      [],
      state
    )
    expect(call).not.toHaveBeenCalled()
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-pending-rollback': { snapshot: true, divergent: true, uncertain: true }
    })
  })

  it('pauses when the host reads back at the pre-push value right after an acknowledged flip', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-readback-rollback' }
    }))
    const state = createRemoteRuntimeHostChatNamingPushState()
    await pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-readback-rollback',
        call,
        readHostNaming: async () => false,
        hostSupports: async () => 'supported' as const
      },
      () => ({ antigravityChatNaming: true }),
      [],
      state
    )
    expect(call).toHaveBeenCalledWith('settings.update', { antigravityChatNaming: true })
    expect(serializeRemoteRuntimeHostChatNamingPushState(state)).toEqual({
      'remote-readback-rollback': { snapshot: false, divergent: true, uncertain: true }
    })
    warn.mockRestore()
  })
})
