import { describe, expect, it, vi } from 'vitest'
import {
  createChatNamingPushPersist,
  createRecoveredPausePublisher,
  isReadyListedRemoteServer,
  readHostNaming,
  registerRemoteRuntimeChatNamingPush
} from './remote-runtime-chat-naming-wiring'
import {
  createRemoteRuntimeHostChatNamingPushState,
  pushRemoteRuntimeHostChatNaming
} from './remote-runtime-host-chat-naming-push'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() }
}))

const succeed = (result: unknown) => async () => ({
  id: 'settings.get',
  ok: true as const,
  result,
  _meta: { runtimeId: 'remote-x' }
})

describe('readHostNaming', () => {
  it('returns an explicit host value', async () => {
    await expect(
      readHostNaming(succeed({ settings: { antigravityChatNaming: true } }))
    ).resolves.toBe(true)
    await expect(
      readHostNaming(succeed({ settings: { antigravityChatNaming: false } }))
    ).resolves.toBe(false)
  })

  it('returns undefined when the host reports no value', async () => {
    await expect(readHostNaming(succeed({ settings: {} }))).resolves.toBeUndefined()
    await expect(
      readHostNaming(succeed({ settings: { antigravityChatNaming: 'yes' } }))
    ).resolves.toBeUndefined()
  })

  it.each([
    ['a string result', 'nope'],
    ['a null result', null],
    ['a string settings reply', { settings: 'nope' }]
  ])('rejects %s instead of guessing a value', async (_label, result) => {
    await expect(readHostNaming(succeed(result))).rejects.toThrow('unreadable settings reply')
  })

  it('rejects when settings.get errors', async () => {
    const fail = async () => ({
      id: 'settings.get',
      ok: false as const,
      error: { code: 'internal', message: 'host unavailable' }
    })
    await expect(readHostNaming(fail)).rejects.toThrow('host unavailable')
  })
})

describe('createChatNamingPushPersist', () => {
  it('fails visibly when the store has no durable flush', async () => {
    const state = createRemoteRuntimeHostChatNamingPushState({ 'remote-x': { pending: true } })
    const persist = createChatNamingPushPersist({} as never, state)
    await expect(persist()).rejects.toThrow('cannot durably save')
  })

  it('flushes the serialized state through updateSettingsAndFlush', async () => {
    const state = createRemoteRuntimeHostChatNamingPushState({
      'remote-x': { snapshot: false, pending: true }
    })
    let applied: Record<string, unknown> = {}
    const updateSettingsAndFlush = vi.fn(
      async (updates: Record<string, unknown>, _options?: { notifyListeners?: boolean }) => {
        applied = updates
        return applied
      }
    )
    const persist = createChatNamingPushPersist(
      {
        updateSettingsAndFlush,
        getSettings: () => applied
      } as never,
      state
    )
    await persist()
    expect(updateSettingsAndFlush).toHaveBeenCalledWith(
      {
        remoteHostChatNamingPushState: {
          'remote-x': { snapshot: false, pending: true, uncertain: true }
        }
      },
      expect.objectContaining({ notifyListeners: true })
    )
    const options = updateSettingsAndFlush.mock.calls[0]?.[1] as {
      shouldUpdate?: (current: unknown) => boolean
    }
    expect(typeof options.shouldUpdate).toBe('function')
    expect(options.shouldUpdate?.({})).toBe(true)
  })

  it('propagates flush failures instead of scheduling silently', async () => {
    const state = createRemoteRuntimeHostChatNamingPushState()
    const updateSettingsAndFlush = vi.fn(async () => {
      throw new Error('flush failed')
    })
    const persist = createChatNamingPushPersist({ updateSettingsAndFlush } as never, state)
    await expect(persist()).rejects.toThrow('flush failed')
  })

  // A store fake applying the same conditional semantics as updateSettingsAndFlush:
  // shouldUpdate is evaluated when the gated write actually lands, one gate per call so
  // tests can assert the store between the stale and fresh writes settling.
  function gatedStore() {
    let stored: Record<string, unknown> = { remoteHostChatNamingPushState: {} }
    const gates: (() => void)[] = []
    const updateSettingsAndFlush = vi.fn(
      async (
        updates: Record<string, unknown>,
        options?: { shouldUpdate?: (current: Record<string, unknown>) => boolean }
      ) => {
        await new Promise<void>((resolve) => gates.push(resolve))
        if (options?.shouldUpdate && !options.shouldUpdate(stored)) {
          return stored
        }
        stored = { ...stored, ...updates }
        return stored
      }
    )
    return {
      updateSettingsAndFlush,
      getSettings: () => stored,
      releaseNext: () => gates.shift()?.(),
      get stored() {
        return stored
      }
    }
  }

  it('skips an in-flight flush superseded by a reconciliation clearing the pause', async () => {
    const gated = gatedStore()
    const state = createRemoteRuntimeHostChatNamingPushState({ 'remote-x': { pending: true } })
    const stale = createChatNamingPushPersist(gated as never, state)()

    state.uncertainHosts.delete('remote-x')
    state.pendingIntents.delete('remote-x')
    state.snapshots.set('remote-x', true)
    const fresh = createChatNamingPushPersist(gated as never, state)()

    gated.releaseNext()
    await expect(stale).rejects.toThrow('superseded')
    // The stale bytes never landed: without the guard this already shows the pause again.
    expect(gated.stored).toEqual({ remoteHostChatNamingPushState: {} })

    gated.releaseNext()
    await fresh
    expect(gated.stored).toEqual({
      remoteHostChatNamingPushState: { 'remote-x': { snapshot: true } }
    })
  })

  it('skips an in-flight flush from a superseded generation', async () => {
    const gated = gatedStore()
    let current = true
    const staleState = createRemoteRuntimeHostChatNamingPushState({ 'remote-x': { pending: true } })
    const stale = createChatNamingPushPersist(gated as never, staleState, {
      isCurrent: () => current
    })()

    current = false
    const freshState = createRemoteRuntimeHostChatNamingPushState({
      'remote-x': { snapshot: false }
    })
    const fresh = createChatNamingPushPersist(gated as never, freshState)()

    gated.releaseNext()
    await expect(stale).rejects.toThrow('superseded')
    expect(gated.stored).toEqual({ remoteHostChatNamingPushState: {} })

    gated.releaseNext()
    await fresh
    expect(gated.stored).toEqual({
      remoteHostChatNamingPushState: { 'remote-x': { snapshot: false } }
    })
  })

  it('keeps publisher retries armed when its flush is skipped, then applies current state', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const gated = gatedStore()
      const state = createRemoteRuntimeHostChatNamingPushState({ 'remote-x': { pending: true } })
      const persist = createChatNamingPushPersist(gated as never, state)
      const publisher = createRecoveredPausePublisher({
        isCurrent: () => true,
        persist,
        serve: vi.fn(),
        warn: (error) => warn(error)
      })
      publisher.publish()
      state.snapshots.set('remote-other', true)
      gated.releaseNext()
      await vi.advanceTimersByTimeAsync(0)
      expect(gated.stored).toEqual({ remoteHostChatNamingPushState: {} })

      await vi.advanceTimersByTimeAsync(5_000)
      gated.releaseNext()
      await vi.advanceTimersByTimeAsync(0)
      expect(gated.stored).toEqual({
        remoteHostChatNamingPushState: {
          'remote-x': { pending: true, uncertain: true },
          'remote-other': { snapshot: true }
        }
      })
    } finally {
      warn.mockRestore()
      vi.useRealTimers()
    }
  })

  it('aborts the host update when the intent flush is skipped', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const gated = gatedStore()
    const state = createRemoteRuntimeHostChatNamingPushState()
    state.persist = createChatNamingPushPersist(gated as never, state)
    const call = vi.fn(async () => ({
      id: 'push',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'remote-x' }
    }))
    const pushPromise = pushRemoteRuntimeHostChatNaming(
      {
        environmentId: 'remote-x',
        call,
        readHostNaming: async () => false,
        hostSupports: async () => 'supported'
      },
      () => ({ antigravityChatNaming: true }),
      [],
      state
    )
    await vi.waitFor(() => expect(gated.updateSettingsAndFlush).toHaveBeenCalled())
    state.snapshots.set('remote-other', true)
    gated.releaseNext()
    await pushPromise
    expect(call).not.toHaveBeenCalled()
    expect(gated.stored).toEqual({ remoteHostChatNamingPushState: {} })
    warn.mockRestore()
  })
})

describe('isReadyListedRemoteServer', () => {
  const listed = { id: 'remote-x' } as never
  const wslListed = { id: 'wsl-x', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } } as never

  it('allows a listed ready remote server', async () => {
    await expect(
      isReadyListedRemoteServer(
        'remote-x',
        async () => listed,
        () => true
      )
    ).resolves.toBe(true)
  })

  it('refuses an unlisted environment even when ready', async () => {
    await expect(
      isReadyListedRemoteServer(
        'wsl-x',
        async () => wslListed,
        () => true
      )
    ).resolves.toBe(false)
  })

  it('refuses a listed server that is not ready', async () => {
    await expect(
      isReadyListedRemoteServer(
        'remote-x',
        async () => listed,
        () => false
      )
    ).resolves.toBe(false)
  })

  it('refuses when the environment cannot be resolved', async () => {
    await expect(
      isReadyListedRemoteServer(
        'gone',
        async () => {
          throw new Error('unknown environment')
        },
        () => true
      )
    ).resolves.toBe(false)
  })
})

describe('registerRemoteRuntimeChatNamingPush load publish', () => {
  function fakeStore(remoteHostChatNamingPushState: unknown) {
    let settings: Record<string, unknown> = { remoteHostChatNamingPushState }
    return {
      getSettings: () => settings,
      onSettingsChanged: () => () => {},
      updateSettings: vi.fn(),
      updateSettingsAndFlush: vi.fn(async (updates: Record<string, unknown>) => {
        settings = { ...settings, ...updates }
        return settings
      })
    }
  }

  it('publishes crash-recovered uncertain state at registration without any host read', async () => {
    const store = fakeStore({ 'remote-x': { pending: true } })
    registerRemoteRuntimeChatNamingPush({
      store: store as never,
      getUserDataPath: () => '/tmp'
    })
    // Served synchronously during registration, before the durable flush lands.
    expect(store.updateSettings).toHaveBeenCalledWith(
      {
        remoteHostChatNamingPushState: {
          'remote-x': { pending: true, uncertain: true }
        }
      },
      { notifyListeners: true }
    )
    await vi.waitFor(() => expect(store.updateSettingsAndFlush).toHaveBeenCalled())
    expect(store.updateSettingsAndFlush).toHaveBeenCalledWith(
      {
        remoteHostChatNamingPushState: {
          'remote-x': { pending: true, uncertain: true }
        }
      },
      expect.objectContaining({ notifyListeners: true })
    )
  })

  it('serves the recovered row while the startup flush is still in flight', () => {
    const store = fakeStore({ 'remote-x': { pending: true } })
    store.updateSettingsAndFlush.mockImplementation(() => new Promise(() => {}))
    registerRemoteRuntimeChatNamingPush({
      store: store as never,
      getUserDataPath: () => '/tmp'
    })
    expect(store.updateSettings).toHaveBeenCalledWith(
      {
        remoteHostChatNamingPushState: {
          'remote-x': { pending: true, uncertain: true }
        }
      },
      { notifyListeners: true }
    )
  })

  it('retries the startup publish after a transient flush failure', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const store = fakeStore({ 'remote-x': { pending: true } })
      store.updateSettingsAndFlush
        .mockRejectedValueOnce(new Error('flush failed'))
        .mockResolvedValue({})
      registerRemoteRuntimeChatNamingPush({
        store: store as never,
        getUserDataPath: () => '/tmp'
      })
      expect(store.updateSettings).toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(store.updateSettingsAndFlush).toHaveBeenCalledTimes(2)
      expect(store.updateSettingsAndFlush).toHaveBeenLastCalledWith(
        {
          remoteHostChatNamingPushState: {
            'remote-x': { pending: true, uncertain: true }
          }
        },
        expect.objectContaining({ notifyListeners: true })
      )
    } finally {
      warn.mockRestore()
      vi.useRealTimers()
    }
  })

  it('publishes nothing at registration when no intent was recovered', async () => {
    const store = fakeStore({ 'remote-x': { snapshot: true } })
    registerRemoteRuntimeChatNamingPush({
      store: store as never,
      getUserDataPath: () => '/tmp'
    })
    await Promise.resolve()
    expect(store.updateSettingsAndFlush).not.toHaveBeenCalled()
    expect(store.updateSettings).not.toHaveBeenCalled()
  })
})

describe('createRecoveredPausePublisher', () => {
  function setup() {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const persist = vi.fn(async () => {})
    const serve = vi.fn()
    let current = true
    const publisher = createRecoveredPausePublisher({
      isCurrent: () => current,
      persist,
      serve,
      warn: (error) => warn(error)
    })
    return {
      persist,
      serve,
      publisher,
      supersede: () => {
        current = false
      },
      restore: () => {
        vi.useRealTimers()
        warn.mockRestore()
      }
    }
  }

  it('does not resurrect a pause cleared by reconciliation when timers fire', async () => {
    const { persist, publisher, restore } = setup()
    persist.mockRejectedValueOnce(new Error('flush failed'))
    publisher.publish()
    await vi.advanceTimersByTimeAsync(0)
    publisher.markFlushed()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(persist).toHaveBeenCalledTimes(1)
    restore()
  })

  it('does not flush after the publisher was superseded by a new registration', async () => {
    const { persist, publisher, supersede, restore } = setup()
    persist.mockRejectedValueOnce(new Error('flush failed'))
    publisher.publish()
    await vi.advanceTimersByTimeAsync(0)
    supersede()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(persist).toHaveBeenCalledTimes(1)
    restore()
  })

  it('stops retrying after a piggyback flush succeeds', async () => {
    const { persist, publisher, restore } = setup()
    persist.mockRejectedValueOnce(new Error('flush failed')).mockResolvedValueOnce(undefined)
    publisher.publish()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(persist).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(persist).toHaveBeenCalledTimes(2)
    restore()
  })

  it('cancels pending timers on cancel', async () => {
    const { persist, publisher, restore } = setup()
    persist.mockRejectedValueOnce(new Error('flush failed'))
    publisher.publish()
    await vi.advanceTimersByTimeAsync(0)
    publisher.cancel()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(persist).toHaveBeenCalledTimes(1)
    restore()
  })
})
