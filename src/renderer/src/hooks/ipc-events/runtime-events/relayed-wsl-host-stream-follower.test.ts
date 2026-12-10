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
    const follow = createRelayedStreamFollower(catchUp)
    // The first stream comes with the catalog load's own fresh reads.
    await follow(RELAYED, Promise.resolve(handle))
    expect(catchUp).not.toHaveBeenCalled()
    // The stream ended (the host restarted, the machine reconnected): what changed meanwhile was never sent.
    await follow(RELAYED, Promise.resolve(handle))
    expect(catchUp).toHaveBeenCalledTimes(1)
    expect(catchUp).toHaveBeenCalledWith(RELAYED)
  })

  it('leaves a paired server’s own streams to their replay', async () => {
    const catchUp = vi.fn()
    const follow = createRelayedStreamFollower(catchUp)
    await follow('paired-server', Promise.resolve(handle))
    await follow('paired-server', Promise.resolve(handle))
    await expect(follow('paired-server', Promise.reject(new Error('down')))).rejects.toThrow()
    expect(catchUp).not.toHaveBeenCalled()
    expect(relist).not.toHaveBeenCalled()
  })

  it('reads the host list again when its machine refuses the stream, and catches up on none', async () => {
    const catchUp = vi.fn()
    const follow = createRelayedStreamFollower(catchUp)
    await expect(follow(RELAYED, Promise.reject(new Error('stopped')))).rejects.toThrow('stopped')
    expect(relist).toHaveBeenCalledWith(RELAYED)
    expect(catchUp).not.toHaveBeenCalled()
  })
})
