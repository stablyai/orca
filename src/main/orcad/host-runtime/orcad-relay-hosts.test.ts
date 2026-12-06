// A headless hub's saved-server watch: the only thing that ends relay links and connections to a
// server the hub removed or paired again, so a missed read must not leave one usable.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { watchSavedServers } from './orcad-relay-hosts'

const saved = (id: string, pairingRevision: number) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only id and pairing revision.
  ({ id, pairingRevision, createdAt: 0 }) as KnownRuntimeEnvironment

const unreadable = async (): Promise<KnownRuntimeEnvironment[]> => {
  throw new Error('unreadable')
}

function start(reads: (() => Promise<KnownRuntimeEnvironment[]>)[]) {
  let changed = (): void => {}
  const retire = vi.fn()
  const added = vi.fn((environment: KnownRuntimeEnvironment) => environment.id)
  const removed = vi.fn()
  const watch = watchSavedServers({
    read: () => reads.shift()!(),
    onCatalogChanged: (listener) => {
      changed = listener
      return () => {}
    },
    retire,
    added,
    removed
  })
  return { watch, changed: () => changed(), retire, added, removed }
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
    expect(hub.added.mock.results.map((result) => result.value)).toEqual([
      'build-box',
      'gpu-box',
      'ci-box',
      'build-box'
    ])
    hub.watch.stop()
  })
})
