// A headless hub's saved-server watch: the only thing that ends relay links and connections to a
// server the hub removed or paired again, so a missed read must not leave one usable.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { activateStatusOwner, watchSavedServers } from './orcad-relay-hosts'

const saved = (id: string, pairingRevision: number) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only id and pairing revision.
  ({ id, pairingRevision, createdAt: 0 }) as KnownRuntimeEnvironment

const unreadable = async (): Promise<KnownRuntimeEnvironment[]> => {
  throw new Error('unreadable')
}

function start(
  reads: (() => Promise<KnownRuntimeEnvironment[]>)[],
  // Saved ids per read of them; by default every listed server and nothing else.
  savedIds: (ReadonlySet<string> | null)[] = []
) {
  let changed = (): void => {}
  let seeded = (): void => {}
  let listedIds: ReadonlySet<string> = new Set()
  const retire = vi.fn()
  const added = vi.fn(
    async (_environment: KnownRuntimeEnvironment, _stillListed: () => boolean) => {}
  )
  const removed = vi.fn((_environmentId: string) => {})
  // What the watch last read of each removed server: its pairing is gone from the registry by then.
  const removedRecords: (KnownRuntimeEnvironment | undefined)[] = []
  const watch = watchSavedServers({
    read: async () => {
      const list = await reads.shift()!()
      listedIds = new Set(list.map((environment) => environment.id))
      return list
    },
    readSavedIds: async () => (savedIds.length > 0 ? savedIds.shift()! : listedIds),
    onCatalogChanged: (listener, options) => {
      changed = listener
      seeded = options?.onSeeded ?? seeded
      return () => {}
    },
    retire,
    added,
    removed: (environmentId, lastListed) => {
      removed(environmentId)
      removedRecords.push(lastListed)
    }
  })
  return {
    watch,
    changed: () => changed(),
    seeded: () => seeded(),
    retire,
    added,
    removed,
    removedRecords
  }
}

describe('headless saved-server watch', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('checks a server a link reached before any read succeeded', async () => {
    vi.useFakeTimers()
    const hub = start([unreadable, async () => []])
    await vi.advanceTimersByTimeAsync(0)
    hub.watch.noteResolved('build-box', 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(hub.retire.mock.calls).toEqual([['build-box']])
    expect(hub.removed.mock.calls).toEqual([['build-box']])
    expect(hub.removedRecords).toEqual([undefined])
    hub.watch.stop()
  })

  it('retries a failed read, without a further list change', async () => {
    vi.useFakeTimers()
    const hub = start([async () => [saved('build-box', 1)], unreadable, async () => []])
    await vi.advanceTimersByTimeAsync(0)
    hub.changed()
    await vi.advanceTimersByTimeAsync(0)
    expect(hub.retire).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(hub.removed.mock.calls).toEqual([['build-box']])
    expect(hub.removedRecords).toEqual([saved('build-box', 1)])
    hub.watch.stop()
  })

  it('retires a server paired again or removed, and closes only the removed one', async () => {
    vi.useFakeTimers()
    const hub = start([
      async () => [saved('build-box', 1), saved('gpu-box', 1), saved('ci-box', 1)],
      async () => [saved('build-box', 2), saved('ci-box', 1)]
    ])
    await vi.advanceTimersByTimeAsync(0)
    hub.changed()
    await vi.advanceTimersByTimeAsync(0)
    expect(hub.retire.mock.calls).toEqual([['build-box'], ['gpu-box']])
    expect(hub.removed.mock.calls).toEqual([['gpu-box']])
    expect(hub.added.mock.calls.map(([environment]) => environment.id)).toEqual([
      'build-box',
      'gpu-box',
      'ci-box',
      'build-box'
    ])
    hub.watch.stop()
  })

  it('retires a re-paired server even when a new link resolved its new pairing first', async () => {
    vi.useFakeTimers()
    const hub = start([async () => [saved('build-box', 1)], async () => [saved('build-box', 2)]])
    await vi.advanceTimersByTimeAsync(0)
    // Phone 1's link is on pairing 1; phone 2 opens on pairing 2 before the list change is read.
    hub.watch.noteResolved('build-box', 2)
    await vi.advanceTimersByTimeAsync(0)
    expect(hub.retire.mock.calls).toEqual([['build-box']])
    hub.watch.stop()
  })

  it('retires a server whose links resolved two pairings during one read', async () => {
    vi.useFakeTimers()
    let finishRead = (_list: KnownRuntimeEnvironment[]): void => {}
    const hub = start([
      () => new Promise((resolve) => (finishRead = resolve)),
      async () => [saved('build-box', 2)]
    ])
    // One link opened on pairing 1, then the server was paired again and another opened on 2.
    hub.watch.noteResolved('build-box', 1)
    hub.watch.noteResolved('build-box', 2)
    finishRead([saved('build-box', 2)])
    await vi.advanceTimersByTimeAsync(0)
    expect(hub.retire.mock.calls).toEqual([['build-box']])
    hub.watch.stop()
  })

  it('keeps the connections of a server whose record is unreadable but still saved', async () => {
    vi.useFakeTimers()
    const hub = start(
      [async () => [saved('build-box', 1)], async () => [], async () => [], async () => []],
      [new Set(['build-box']), null, new Set()]
    )
    await vi.advanceTimersByTimeAsync(0)
    hub.changed()
    await vi.advanceTimersByTimeAsync(0)
    expect(hub.retire.mock.calls).toEqual([['build-box']])
    expect(hub.removed).not.toHaveBeenCalled()
    // Saved ids that can't be read prove nothing: retried, still kept.
    hub.changed()
    await vi.advanceTimersByTimeAsync(0)
    expect(hub.removed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(hub.removed.mock.calls).toEqual([['build-box']])
    hub.watch.stop()
  })

  it('reads again once the watch is seeded, so a server added before that is not missed', async () => {
    vi.useFakeTimers()
    const hub = start([async () => [], async () => [saved('build-box', 1)]])
    await vi.advanceTimersByTimeAsync(0)
    expect(hub.added).not.toHaveBeenCalled()
    hub.seeded()
    await vi.advanceTimersByTimeAsync(0)
    expect(hub.added.mock.calls.map(([environment]) => environment.id)).toEqual(['build-box'])
    hub.watch.stop()
  })

  it('retries a status owner that failed to start, until the server is removed', async () => {
    vi.useFakeTimers()
    const hub = start([async () => [saved('build-box', 1)], async () => []])
    hub.added.mockRejectedValue(new Error('not yet'))
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(hub.added).toHaveBeenCalledTimes(3)
    hub.changed()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(hub.added).toHaveBeenCalledTimes(3)
    hub.watch.stop()
  })

  it('closes what a status owner lookup made after its server was removed', async () => {
    vi.useFakeTimers()
    const hub = start([async () => [saved('build-box', 1)], async () => []])
    let finishLookup = (): void => {}
    hub.added.mockImplementation(() => new Promise<void>((resolve) => (finishLookup = resolve)))
    await vi.advanceTimersByTimeAsync(0)
    const [, stillListed] = hub.added.mock.calls[0]!
    hub.changed()
    await vi.advanceTimersByTimeAsync(0)
    expect(stillListed()).toBe(false)
    hub.removed.mockClear()
    finishLookup()
    await vi.advanceTimersByTimeAsync(0)
    expect(hub.removed.mock.calls).toEqual([['build-box']])
    hub.watch.stop()
  })
})

describe('headless status owner activation', () => {
  it('starts no status work once the relay stopped while the owner resolved', async () => {
    const activate = vi.fn()
    let resolveOwner = (_owner: { activate: () => void }): void => {}
    let live = true
    const pending = activateStatusOwner(
      'build-box',
      () => new Promise((resolve) => (resolveOwner = resolve)),
      () => live
    )
    live = false
    resolveOwner({ activate })
    await pending
    expect(activate).not.toHaveBeenCalled()
  })
})
