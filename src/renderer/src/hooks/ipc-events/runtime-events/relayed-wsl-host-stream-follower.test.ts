import { describe, expect, it, vi } from 'vitest'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { createRelayedStreamFollower } from './relayed-wsl-host-client-events'

const relist = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog', () => ({
  relistRelayedWslHostAfterRefusal: relist
}))

const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'win',
  hostEnvironmentId: 'wsl:Ubuntu'
})
const handle = { unsubscribe: () => {} }

describe('a relayed WSL host’s client-event streams', () => {
  it('catches up once on each stream after the first, since a relayed stream ends rather than replays', async () => {
    const catchUp = vi.fn()
    const follow = createRelayedStreamFollower(catchUp, vi.fn())
    // The first stream comes with the catalog load's own fresh reads.
    await follow(RELAYED, () => Promise.resolve(handle))
    expect(catchUp).not.toHaveBeenCalled()
    // The stream ended (the host restarted, the machine reconnected): what changed meanwhile was never sent.
    await follow(RELAYED, () => Promise.resolve(handle))
    expect(catchUp).toHaveBeenCalledTimes(1)
    expect(catchUp).toHaveBeenCalledWith(RELAYED)
  })

  it('leaves a paired server’s own streams to their replay', async () => {
    const catchUp = vi.fn()
    const follow = createRelayedStreamFollower(catchUp, vi.fn())
    await follow('paired-server', () => Promise.resolve(handle))
    await follow('paired-server', () => Promise.resolve(handle))
    await expect(follow('paired-server', () => Promise.reject(new Error('down')))).rejects.toThrow()
    expect(catchUp).not.toHaveBeenCalled()
    expect(relist).not.toHaveBeenCalled()
  })

  it('reads the host list again when its machine refuses the stream, and catches up on none', async () => {
    const catchUp = vi.fn()
    const follow = createRelayedStreamFollower(catchUp, vi.fn())
    await expect(follow(RELAYED, () => Promise.reject(new Error('stopped')))).rejects.toThrow(
      'stopped'
    )
    expect(relist).toHaveBeenCalledWith(RELAYED)
    expect(catchUp).not.toHaveBeenCalled()
  })

  it('reads a relayed host’s columns only once its stream opens, since that read would wake a stopped host', async () => {
    // The machine idle-stopped the host, but this client's host list still says it runs: the stream
    // is retried before the list catches up. The stream itself never wakes a stopped host.
    const readStatuses = vi.fn()
    const follow = createRelayedStreamFollower(vi.fn(), readStatuses)
    let refuse!: (error: Error) => void
    const opening = follow(
      RELAYED,
      () => new Promise<typeof handle>((_, reject) => (refuse = reject))
    )
    await Promise.resolve()
    expect(readStatuses).not.toHaveBeenCalled()
    refuse(new Error('stopped'))
    await expect(opening).rejects.toThrow('stopped')
    expect(readStatuses).not.toHaveBeenCalled()

    // Once the host runs again and the stream opens, its columns are read.
    await follow(RELAYED, () => Promise.resolve(handle))
    expect(readStatuses).toHaveBeenCalledExactlyOnceWith(RELAYED)
  })

  it('reads a paired server’s own columns as its stream opens', async () => {
    const readStatuses = vi.fn()
    const follow = createRelayedStreamFollower(vi.fn(), readStatuses)
    void follow('paired-server', () => new Promise(() => {}))
    expect(readStatuses).toHaveBeenCalledExactlyOnceWith('paired-server')
  })
})
