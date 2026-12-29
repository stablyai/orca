import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRelayedStreamFollower, type FollowedStream } from './relayed-wsl-host-client-events'
import { createRuntimeClientEventsSync } from './runtime-client-events-sync'

vi.mock('@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog', () => ({
  refreshRelayedWslHostsFresh: vi.fn(),
  relistRelayedWslHostAfterRefusal: vi.fn(async () => {})
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-background-read', () => ({
  noteRelayedHostCatchUp: vi.fn()
}))

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

describe('createRelayedStreamFollower non-relayed fresh-stream catch-up', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('fires catchUp once on fresh non-relayed onReady after onClose, never on initial ready', async () => {
    const catchUp = vi.fn()
    const readStatuses = vi.fn()
    const follower = createRelayedStreamFollower(catchUp, readStatuses)
    const streams: FollowedStream[] = []
    const onClose = vi.fn()

    await follower('env-direct', { onError: vi.fn(), onClose }, async (stream) => {
      streams.push(stream)
      return { unsubscribe: vi.fn() }
    })

    // Initial stream ready: establishes baseline, no catch-up yet.
    streams[0].onReady()
    expect(catchUp).not.toHaveBeenCalled()

    // Stream closes and a fresh non-replayed stream opens.
    streams[0].onClose()
    expect(onClose).toHaveBeenCalledTimes(1)

    await follower('env-direct', { onError: vi.fn(), onClose }, async (stream) => {
      streams.push(stream)
      return { unsubscribe: vi.fn() }
    })

    // Stale ready on closed stream is ignored.
    streams[0].onReady()
    expect(catchUp).not.toHaveBeenCalled()

    // Fresh stream ready triggers catchUp exactly once.
    streams[1].onReady()
    streams[1].onReady()
    expect(catchUp).toHaveBeenCalledTimes(1)
    expect(catchUp).toHaveBeenCalledWith('env-direct')
  })

  it('does not double-fire catchUp when replay already handled the stream turn before onReady', async () => {
    const catchUp = vi.fn()
    const follower = createRelayedStreamFollower(catchUp, vi.fn())
    const streams: FollowedStream[] = []

    await follower('env-direct', { onError: vi.fn(), onClose: vi.fn() }, async (stream) => {
      streams.push(stream)
      return { unsubscribe: vi.fn() }
    })
    streams[0].onReady()
    streams[0].onClose()

    await follower('env-direct', { onError: vi.fn(), onClose: vi.fn() }, async (stream) => {
      streams.push(stream)
      return { unsubscribe: vi.fn() }
    })

    // Replay fires catchUp and marks the stream turn handled before onReady runs.
    streams[1].onReplay()
    catchUp('env-direct')
    streams[1].onReady()
    expect(catchUp).toHaveBeenCalledTimes(1)
  })

  it('cleans up everReadyNonRelayed across 20 create/remove cycles via createRuntimeClientEventsSync', async () => {
    const catchUp = vi.fn()
    const follower = createRelayedStreamFollower(catchUp, vi.fn())
    let desired: string[] = []
    const openedByEnv = new Map<string, FollowedStream[]>()

    const sync = createRuntimeClientEventsSync({
      getDesiredEnvironmentIds: () => desired,
      subscribe: (environmentId, _onEvent, onError, _isCurrent, onClose) =>
        follower(environmentId, { onError, onClose }, async (stream) => {
          const list = openedByEnv.get(environmentId) ?? []
          list.push(stream)
          openedByEnv.set(environmentId, list)
          return { unsubscribe: vi.fn() }
        }),
      onEvent: vi.fn(),
      onDispose: follower.dispose,
      random: () => 0
    })

    for (let i = 0; i < 20; i += 1) {
      const envId = `env-${i}`
      desired = [envId]
      sync.sync()
      await flushMicrotasks()
      openedByEnv.get(envId)!.at(-1)!.onReady()

      // Remove host -> disposes everReadyNonRelayed and active stream entry.
      desired = []
      sync.sync()
      await flushMicrotasks()
    }

    // Re-adding all 20 disposed hosts treats them as fresh (0 catchUp calls on first ready),
    // and firing ready on any retired stream also produces 0 catchUp calls.
    for (let i = 0; i < 20; i += 1) {
      const envId = `env-${i}`
      const retiredStream = openedByEnv.get(envId)![0]
      retiredStream.onReady()
      desired = [envId]
      sync.sync()
      await flushMicrotasks()
      openedByEnv.get(envId)!.at(-1)!.onReady()
    }
    expect(catchUp).not.toHaveBeenCalled()

    sync.stop()
  })

  it('preserves relayed WSL everAdmitted catch-up behavior untouched', async () => {
    const catchUp = vi.fn()
    const readStatuses = vi.fn()
    const follower = createRelayedStreamFollower(catchUp, readStatuses)
    const relayedId = 'relayed-wsl:machine-1:ubuntu'
    const streams: FollowedStream[] = []

    await follower(relayedId, { onError: vi.fn(), onClose: vi.fn() }, async (stream) => {
      streams.push(stream)
      return { unsubscribe: vi.fn() }
    })
    expect(readStatuses).not.toHaveBeenCalled()
    streams[0].onReady()
    expect(readStatuses).toHaveBeenCalledTimes(1)
    expect(catchUp).not.toHaveBeenCalled()

    streams[0].onClose()
    await follower(relayedId, { onError: vi.fn(), onClose: vi.fn() }, async (stream) => {
      streams.push(stream)
      return { unsubscribe: vi.fn() }
    })
    streams[1].onReady()
    expect(catchUp).toHaveBeenCalledTimes(1)
    expect(catchUp).toHaveBeenCalledWith(relayedId)
  })
})
