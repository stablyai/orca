import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_SHARED_HOSTS, setSharedHosts } from '#shared/remote-runtime/pairing/shared-host-keys'
import { readKnownRuntimeHostIds } from './runtime-known-host-ids'

const saved = vi.hoisted(() => ({ ids: new Set<string>(), reads: 0 }))

// Counts saved-list reads, so the test sees when one starts instead of guessing from file timing.
vi.mock('./runtime-environment-saved-ids', () => ({
  readSavedRuntimeEnvironmentIds: vi.fn(async () => {
    saved.reads += 1
    return new Set(saved.ids)
  })
}))

describe('readKnownRuntimeHostIds', () => {
  beforeEach(() => {
    saved.ids = new Set()
    saved.reads = 0
    // Each case starts from a process that keeps no shares, whichever case runs first.
    setSharedHosts(NO_SHARED_HOSTS)
  })
  afterEach(() => {
    setSharedHosts(NO_SHARED_HOSTS)
  })

  // A removal pass acts on this list, so a server missing from it has its connections closed.
  it('reads the saved list only after the kept shares are ready', async () => {
    saved.ids = new Set(['kept'])
    let sharesLoaded = (): void => {}
    const loading = new Promise<void>((resolve) => (sharesLoaded = resolve))
    try {
      setSharedHosts({ ...NO_SHARED_HOSTS, ready: () => loading })

      const known = readKnownRuntimeHostIds('/unused')
      // Pending work gets a turn first; the saved list must still be unread while shares load.
      await new Promise((resolve) => setImmediate(resolve))
      expect(saved.reads).toBe(0)
      // A save while the shares load, as `orca environment rm` or re-pairing would do.
      saved.ids = new Set(['kept', 'saved-while-loading'])
      sharesLoaded()

      expect(await known).toEqual(new Set(['kept', 'saved-while-loading']))
      expect(saved.reads).toBe(1)
    } finally {
      // Released even when a step failed, so the read never outlives the test.
      sharesLoaded()
    }
  })

  it('cannot say while the kept shares are unreadable', async () => {
    await expect(readKnownRuntimeHostIds('/unused')).resolves.toEqual(new Set())
    setSharedHosts({ ...NO_SHARED_HOSTS, keptEnvironmentIds: () => null })

    await expect(readKnownRuntimeHostIds('/unused')).resolves.toBeNull()
  })
})
