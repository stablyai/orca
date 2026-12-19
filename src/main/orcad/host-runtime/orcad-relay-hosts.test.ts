// A headless hub's saved-server watch: ends relay links and transports when a server is removed or
// re-paired, and retries failed reads so a missed read never leaves a stale pairing usable.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { createOrcadPairedEnvironmentOptions } from './orcad-paired-environment-options'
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
  const added = vi.fn((_environment: KnownRuntimeEnvironment) => {})
  const removed = vi.fn()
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
    removed
  })
  return { watch, changed: () => changed(), seeded: () => seeded(), retire, added, removed }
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
    expect(hub.added.mock.calls.map(([environment]) => environment.id)).toEqual([
      'build-box',
      'gpu-box',
      'ci-box',
      'build-box'
    ])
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

  it('retries failed status-owner activation without retiring links, and deduplicates once active', async () => {
    vi.useFakeTimers()
    const retire = vi.fn()
    const removed = vi.fn()
    const outcomes = [false, true]
    const added = vi.fn(async () => outcomes.shift() ?? true)
    const watch = watchSavedServers({
      read: async () => [saved('build-box', 1)],
      readSavedIds: async () => new Set(['build-box']),
      onCatalogChanged: () => () => {},
      retire,
      added,
      removed
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(added).toHaveBeenCalledTimes(1)
    expect(retire).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1_000)
    expect(added).toHaveBeenCalledTimes(2)
    expect(retire).not.toHaveBeenCalled()

    // Once active, further passes do not reactivate or schedule retries.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(added).toHaveBeenCalledTimes(2)
    expect(retire).not.toHaveBeenCalled()
    expect(removed).not.toHaveBeenCalled()
    watch.stop()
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
    expect(await pending).toBe(true)
    expect(activate).not.toHaveBeenCalled()
  })

  it('reports failure while live so the watcher retries, and succeeds once stopped', async () => {
    const failingOwner = async () => {
      throw new Error('owner unavailable')
    }
    expect(await activateStatusOwner('build-box', failingOwner, () => true)).toBe(false)
    expect(await activateStatusOwner('build-box', failingOwner, () => false)).toBe(true)
  })
})

describe('orcad paired environment RPC wiring', () => {
  const tempDirs: string[] = []

  afterAll(async () => {
    await removeTempDirs(tempDirs.splice(0))
  })

  it('wires relay hosts when enabled and detaches cleanly on shutdown', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'orcad-paired-env-'))
    tempDirs.push(dataDir)
    setAppEnvironment({
      getPath: () => dataDir,
      getAppPath: () => dataDir,
      getVersion: () => '0.0.0',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    const setMobileDesktopRelayHosts = vi.fn()
    const rpc = {
      pairedDeviceName: () => null,
      pairedDeviceTypist: () => null,
      setMobileDesktopRelayHosts
    }
    const { bindRpc } = createOrcadPairedEnvironmentOptions(true)
    const unbind = bindRpc(rpc)
    await vi.waitFor(() => expect(setMobileDesktopRelayHosts).toHaveBeenCalledTimes(1))
    expect(setMobileDesktopRelayHosts.mock.calls[0]?.[0]).not.toBeNull()

    unbind()
    expect(setMobileDesktopRelayHosts).toHaveBeenLastCalledWith(null)
  })

  it('does not wire relay hosts when disabled', async () => {
    const setMobileDesktopRelayHosts = vi.fn()
    const { bindRpc } = createOrcadPairedEnvironmentOptions(false)
    const unbind = bindRpc({
      pairedDeviceName: () => null,
      pairedDeviceTypist: () => null,
      setMobileDesktopRelayHosts
    })
    await Promise.resolve()
    unbind()
    expect(setMobileDesktopRelayHosts).not.toHaveBeenCalled()
  })
})
