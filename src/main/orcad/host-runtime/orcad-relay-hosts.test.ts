// A headless hub's saved-server watch: the only thing that ends relay links to a server the hub
// removed or paired again, so a missed read must not leave one usable.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { watchSavedServers } from './orcad-relay-hosts'

const saved = (id: string, pairingRevision: number) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only id and pairing revision.
  ({ id, pairingRevision, createdAt: 0 }) as KnownRuntimeEnvironment

describe('headless saved-server watch', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('retires a server a link reached before any read succeeded, without a further list change', async () => {
    vi.useFakeTimers()
    const retire = vi.fn()
    const read = vi
      .fn<() => Promise<KnownRuntimeEnvironment[]>>()
      .mockRejectedValueOnce(new Error('unreadable'))
      .mockResolvedValue([])
    const watch = watchSavedServers({ read, onCatalogChanged: undefined, retire, saved: () => {} })
    watch.noteResolved('build-box', 1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(retire.mock.calls).toEqual([['build-box']])
    watch.stop()
  })

  it('retires a server paired again, and leaves one whose pairing is unchanged', async () => {
    let changed = (): void => {}
    let list = [saved('build-box', 1), saved('gpu-box', 1)]
    const retire = vi.fn()
    const seen = vi.fn()
    const watch = watchSavedServers({
      read: async () => list,
      onCatalogChanged: (listener) => {
        changed = listener
        return () => {}
      },
      retire,
      saved: seen
    })
    await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(2))
    list = [saved('build-box', 2), saved('gpu-box', 1)]
    changed()
    await vi.waitFor(() => expect(retire.mock.calls).toEqual([['build-box']]))
    watch.stop()
  })
})
