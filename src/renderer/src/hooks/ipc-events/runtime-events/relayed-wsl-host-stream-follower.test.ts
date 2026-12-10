import { afterEach, describe, expect, it, vi } from 'vitest'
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

/** An opening as the relay sends it: it resolves once sent; the host's `ready` (admitted) or its
 *  machine's ok:false (refused) arrives later on the stream. */
function sentStream() {
  let ready: () => void = () => {}
  const open = (onReady: () => void) => {
    ready = onReady
    return Promise.resolve(handle)
  }
  return { open, admit: () => ready() }
}

afterEach(() => relist.mockClear())

describe('a relayed WSL host’s client-event streams', () => {
  it('catches up once on each admitted stream after the first, since a relayed stream ends rather than replays', async () => {
    const catchUp = vi.fn()
    const readStatuses = vi.fn()
    const follow = createRelayedStreamFollower(catchUp, readStatuses)
    // The first stream comes with the catalog load's own fresh reads.
    const first = sentStream()
    await follow(RELAYED, first.open)
    first.admit()
    expect(catchUp).not.toHaveBeenCalled()
    // The stream ended (the host restarted, the machine reconnected): what changed meanwhile was never sent.
    const second = sentStream()
    await follow(RELAYED, second.open)
    second.admit()
    second.admit()
    expect(catchUp).toHaveBeenCalledExactlyOnceWith(RELAYED)
    expect(readStatuses).toHaveBeenCalledExactlyOnceWith(RELAYED)
  })

  it('reads nothing when the opening is sent but its machine refuses it, as for a host it stopped idle', async () => {
    // This client's host list still says the host runs, so the stream is retried. The opening
    // resolves once sent; the machine's ok:false comes after and no `ready` ever does. A read here
    // would wake the host the stream itself never wakes.
    const catchUp = vi.fn()
    const readStatuses = vi.fn()
    const follow = createRelayedStreamFollower(catchUp, readStatuses)
    await follow(RELAYED, sentStream().open)
    await follow(RELAYED, sentStream().open)
    expect(readStatuses).not.toHaveBeenCalled()
    expect(catchUp).not.toHaveBeenCalled()

    // Once the host runs again and admits a stream, its columns are read exactly once.
    const admitted = sentStream()
    await follow(RELAYED, admitted.open)
    expect(readStatuses).not.toHaveBeenCalled()
    admitted.admit()
    expect(readStatuses).toHaveBeenCalledExactlyOnceWith(RELAYED)
    expect(catchUp).not.toHaveBeenCalled()
  })

  it('reads the host list again when the opening itself fails, and reads nothing else', async () => {
    const catchUp = vi.fn()
    const readStatuses = vi.fn()
    const follow = createRelayedStreamFollower(catchUp, readStatuses)
    await expect(follow(RELAYED, () => Promise.reject(new Error('stopped')))).rejects.toThrow(
      'stopped'
    )
    expect(relist).toHaveBeenCalledWith(RELAYED)
    expect(catchUp).not.toHaveBeenCalled()
    expect(readStatuses).not.toHaveBeenCalled()
  })

  it('reads a paired server’s own columns as its stream opens, and leaves the rest to its replay', async () => {
    const catchUp = vi.fn()
    const readStatuses = vi.fn()
    const follow = createRelayedStreamFollower(catchUp, readStatuses)
    void follow('paired-server', () => new Promise(() => {}))
    expect(readStatuses).toHaveBeenCalledExactlyOnceWith('paired-server')
    await expect(follow('paired-server', () => Promise.reject(new Error('down')))).rejects.toThrow()
    expect(catchUp).not.toHaveBeenCalled()
    expect(relist).not.toHaveBeenCalled()
  })
})

describe('a newly listed relayed WSL host’s project refresh', () => {
  it('waits for its stream to be admitted, so a host its machine stopped idle is never read', async () => {
    const follow = createRelayedStreamFollower(vi.fn(), vi.fn())
    const refresh = vi.fn()
    follow.afterAdmission(RELAYED, refresh)
    // Sent, then refused by its machine: no `ready`, so the untagged read never goes out.
    await follow(RELAYED, sentStream().open)
    expect(refresh).not.toHaveBeenCalled()
    const admitted = sentStream()
    await follow(RELAYED, admitted.open)
    admitted.admit()
    expect(refresh).toHaveBeenCalledOnce()
    // Once admitted, a later refresh reads at once; any other host never waits.
    follow.afterAdmission(RELAYED, refresh)
    follow.afterAdmission('ssh-host', refresh)
    expect(refresh).toHaveBeenCalledTimes(3)
  })
})
