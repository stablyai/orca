import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { createRelayedStreamFollower, type FollowedStream } from './relayed-wsl-host-client-events'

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
  let followed: FollowedStream | null = null
  let streamError: (error: unknown) => void = () => {}
  const open = (stream: FollowedStream, onError: (error: unknown) => void) => {
    followed = stream
    streamError = onError
    return Promise.resolve(handle)
  }
  return {
    open,
    admit: () => followed?.onReady(),
    close: () => followed?.onClose(),
    fail: (error: unknown) => streamError(error)
  }
}
const ends = { onError: () => {}, onClose: () => {} }

afterEach(() => relist.mockClear())

describe('a relayed WSL host’s client-event streams', () => {
  it('catches up once on each admitted stream after the first, since a relayed stream ends rather than replays', async () => {
    const catchUp = vi.fn()
    const readStatuses = vi.fn()
    const follow = createRelayedStreamFollower(catchUp, readStatuses)
    // The first stream comes with the catalog load's own fresh reads.
    const first = sentStream()
    await follow(RELAYED, ends, first.open)
    first.admit()
    expect(catchUp).not.toHaveBeenCalled()
    // The stream ended (the host restarted, the machine reconnected): what changed meanwhile was never sent.
    const second = sentStream()
    await follow(RELAYED, ends, second.open)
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
    await follow(RELAYED, ends, sentStream().open)
    await follow(RELAYED, ends, sentStream().open)
    expect(readStatuses).not.toHaveBeenCalled()
    expect(catchUp).not.toHaveBeenCalled()

    // Once the host runs again and admits a stream, its columns are read exactly once.
    const admitted = sentStream()
    await follow(RELAYED, ends, admitted.open)
    expect(readStatuses).not.toHaveBeenCalled()
    admitted.admit()
    expect(readStatuses).toHaveBeenCalledExactlyOnceWith(RELAYED)
    expect(catchUp).not.toHaveBeenCalled()
  })

  it('reads the host list again when the opening itself fails, and reads nothing else', async () => {
    const catchUp = vi.fn()
    const readStatuses = vi.fn()
    const follow = createRelayedStreamFollower(catchUp, readStatuses)
    await expect(follow(RELAYED, ends, () => Promise.reject(new Error('stopped')))).rejects.toThrow(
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
    void follow('paired-server', ends, () => new Promise(() => {}))
    expect(readStatuses).toHaveBeenCalledExactlyOnceWith('paired-server')
    await expect(
      follow('paired-server', ends, () => Promise.reject(new Error('down')))
    ).rejects.toThrow()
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
    await follow(RELAYED, ends, sentStream().open)
    expect(refresh).not.toHaveBeenCalled()
    const admitted = sentStream()
    await follow(RELAYED, ends, admitted.open)
    admitted.admit()
    expect(refresh).toHaveBeenCalledOnce()
    // Once admitted, a later refresh reads at once; any other host never waits.
    follow.afterAdmission(RELAYED, refresh)
    follow.afterAdmission('ssh-host', refresh)
    expect(refresh).toHaveBeenCalledTimes(3)
  })

  it('holds a read again once the admitted stream closes, until the next stream is admitted', async () => {
    // The machine dropped away; the host idled meanwhile. Its reconnect still lists the host awake.
    const follow = createRelayedStreamFollower(vi.fn(), vi.fn())
    const first = sentStream()
    await follow(RELAYED, ends, first.open)
    first.admit()
    first.close()
    const refresh = vi.fn()
    follow.afterAdmission(RELAYED, refresh)
    // Its next stream is sent but never admitted: the untagged read would wake the host.
    await follow(RELAYED, ends, sentStream().open)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('holds a read again once the admitted stream is retired, until the next stream is admitted', async () => {
    // The machine left contact and its stream was retired: unsubscribed, with no close to follow.
    const follow = createRelayedStreamFollower(vi.fn(), vi.fn())
    const first = sentStream()
    const unsubscribe = vi.fn()
    const subscription = await follow(RELAYED, ends, (stream, onError) =>
      first.open(stream, onError).then(() => ({ unsubscribe }))
    )
    first.admit()
    subscription.unsubscribe()
    // The stream itself is released too, or main keeps it open.
    expect(unsubscribe).toHaveBeenCalledOnce()
    // On reconnect the stale list asks for a refresh before a new stream is followed.
    const refresh = vi.fn()
    follow.afterAdmission(RELAYED, refresh)
    expect(refresh).not.toHaveBeenCalled()
    await follow(RELAYED, ends, sentStream().open)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('keeps a stream admitted through an error, since a stream outlives its errors', async () => {
    const follow = createRelayedStreamFollower(vi.fn(), vi.fn())
    const refresh = vi.fn()
    const stream = sentStream()
    await follow(RELAYED, ends, stream.open)
    // An error before its `ready` (a retained SSH state it could not read, a transport hiccup)...
    stream.fail(new Error('hiccup'))
    follow.afterAdmission(RELAYED, refresh)
    expect(refresh).not.toHaveBeenCalled()
    // ...and the same stream's later `ready` still runs the held read.
    stream.admit()
    expect(refresh).toHaveBeenCalledOnce()
    stream.fail(new Error('hiccup'))
    follow.afterAdmission(RELAYED, refresh)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('holds a read again once a new stream replaces the admitted one', async () => {
    const follow = createRelayedStreamFollower(vi.fn(), vi.fn())
    const refresh = vi.fn()
    const replaced = sentStream()
    await follow(RELAYED, ends, replaced.open)
    replaced.admit()
    const next = sentStream()
    await follow(RELAYED, ends, next.open)
    follow.afterAdmission(RELAYED, refresh)
    expect(refresh).not.toHaveBeenCalled()
    // The replaced stream's late close does not touch the newer stream.
    replaced.close()
    next.admit()
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('never lets a replaced stream’s late ready admit the newer one', async () => {
    const readStatuses = vi.fn()
    const follow = createRelayedStreamFollower(vi.fn(), readStatuses)
    const refresh = vi.fn()
    follow.afterAdmission(RELAYED, refresh)
    const replaced = sentStream()
    await follow(RELAYED, ends, replaced.open)
    const next = sentStream()
    await follow(RELAYED, ends, next.open)
    // The old stream's ready arrives after its replacement opened, which is not yet admitted.
    replaced.admit()
    expect(refresh).not.toHaveBeenCalled()
    expect(readStatuses).not.toHaveBeenCalled()
    next.admit()
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('reads the host list again when a stream reports an error, then passes the error on', async () => {
    const follow = createRelayedStreamFollower(vi.fn(), vi.fn())
    const onError = vi.fn()
    const stream = sentStream()
    await follow(RELAYED, { onError, onClose: () => {} }, stream.open)
    const refusal = { code: 'runtime_unavailable', message: 'stopped' }
    stream.fail(refusal)
    expect(relist).toHaveBeenCalledExactlyOnceWith(RELAYED)
    expect(onError).toHaveBeenCalledExactlyOnceWith(refusal)
  })

  it('passes a stream’s close and error on to the subscriber', async () => {
    const follow = createRelayedStreamFollower(vi.fn(), vi.fn())
    const onClose = vi.fn()
    const onError = vi.fn()
    const stream = sentStream()
    await follow(RELAYED, { onError, onClose }, stream.open)
    stream.close()
    stream.fail(new Error('reset'))
    expect(onClose).toHaveBeenCalledOnce()
    expect(onError).toHaveBeenCalledOnce()
  })
})
