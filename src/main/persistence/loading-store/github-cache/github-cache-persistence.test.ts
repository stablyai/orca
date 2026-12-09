import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreRuntimeState } from '../store-runtime-state'
import type * as GitHubCacheDatabase from './github-cache-database'

const { openGitHubCacheRowsMock } = vi.hoisted(() => ({ openGitHubCacheRowsMock: vi.fn() }))

vi.mock('./github-cache-database', async (importOriginal) => ({
  ...(await importOriginal<typeof GitHubCacheDatabase>()),
  openGitHubCacheRows: openGitHubCacheRowsMock
}))

import {
  _internals,
  drainGithubCacheWrites,
  persistGithubCache,
  persistGithubCacheBarrier
} from './github-cache-persistence'
import { GitHubCacheWriteError } from './github-cache-writer-client'

type Runtime = Parameters<typeof persistGithubCache>[0]

const INTERVAL_MS = 3 * 60_000

function runtime(overrides: Partial<Runtime> = {}): Runtime {
  return {
    dataFile: '/profile/orca-data.json',
    githubCacheDirty: true,
    githubCacheLegacyFileHash: 'legacy-hash',
    githubCachePersistenceDisabled: false,
    githubCachePersistedAt: Date.now() - INTERVAL_MS,
    githubCachePersistTimer: null,
    githubCacheRetryDelayMs: 0,
    profileMaintenancePending: false,
    quitFlushStarted: false,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the routine save reads only state.githubCache.
    state: {
      githubCache: { pr: { 'o/r#1': { fetchedAt: 1 } }, issue: {} }
    } as unknown as StoreRuntimeState['state'],
    writesFrozen: false,
    ...overrides
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void } {
  let resolve!: () => void
  let reject!: (e: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('persistGithubCache routine saves', () => {
  const writer = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    openGitHubCacheRowsMock.mockReset()
    writer.mockReset()
    _internals.setOffMainWriterForTests(writer)
  })

  afterEach(() => {
    _internals.setOffMainWriterForTests(null)
    vi.useRealTimers()
  })

  it('commits a due save on the writer thread without opening SQLite on main', async () => {
    writer.mockResolvedValue(undefined)
    const r = runtime()

    persistGithubCache(r, 'routine')
    await drainGithubCacheWrites(r)

    expect(openGitHubCacheRowsMock).not.toHaveBeenCalled()
    expect(writer).toHaveBeenCalledWith(
      '/profile/orca-data.json',
      [{ key: 'pr\u0000o/r#1', json: '{"fetchedAt":1}' }],
      { busyTimeoutMs: 25, importedLegacyFileHash: 'legacy-hash' }
    )
    expect(r.githubCacheDirty).toBe(false)
    expect(r.githubCacheLegacyFileHash).toBeNull()
    expect(r.githubCachePersistedAt).toBe(Date.now())
  })

  it('keeps one save in flight and drains only once it finishes', async () => {
    const pending = deferred()
    writer.mockReturnValue(pending.promise)
    const r = runtime()

    persistGithubCache(r, 'routine')
    r.githubCacheDirty = true
    persistGithubCache(r, 'routine')
    expect(writer).toHaveBeenCalledTimes(1)

    let drained = false
    const drain = drainGithubCacheWrites(r).then(() => {
      drained = true
    })
    await Promise.resolve()
    expect(drained).toBe(false)

    pending.resolve()
    await drain
    expect(drained).toBe(true)
    // The change made mid-save waits for the next interval rather than writing again at once.
    expect(writer).toHaveBeenCalledTimes(1)
    expect(r.githubCachePersistTimer).not.toBeNull()
  })

  it('restores dirty and retries at its backoff after a failed save', async () => {
    writer.mockRejectedValueOnce(new GitHubCacheWriteError('database is locked', true))
    writer.mockResolvedValueOnce(undefined)
    const r = runtime()

    persistGithubCache(r, 'routine')
    await drainGithubCacheWrites(r)
    expect(r.githubCacheDirty).toBe(true)
    expect(r.githubCacheLegacyFileHash).toBe('legacy-hash')
    expect(r.githubCacheRetryDelayMs).toBe(5_000)

    await vi.advanceTimersByTimeAsync(5_000)
    await drainGithubCacheWrites(r)
    expect(writer).toHaveBeenCalledTimes(2)
    expect(r.githubCacheDirty).toBe(false)
    expect(openGitHubCacheRowsMock).not.toHaveBeenCalled()
  })

  it('retries a snapshot that cannot serialize instead of throwing from the timer', async () => {
    writer.mockResolvedValue(undefined)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = runtime()
    const cache = r.state.githubCache
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a BigInt makes JSON.stringify throw, the failure under test.
    cache.pr['o/r#1'] = { fetchedAt: 1n } as unknown as (typeof cache.pr)[string]

    expect(() => persistGithubCache(r, 'routine')).not.toThrow()
    expect(writer).not.toHaveBeenCalled()
    expect(r.githubCacheDirty).toBe(true)

    cache.pr['o/r#1'] = { data: null, fetchedAt: 2 }
    await vi.advanceTimersByTimeAsync(5_000)
    await drainGithubCacheWrites(r)
    expect(writer).toHaveBeenCalledTimes(1)
    expect(r.githubCacheDirty).toBe(false)
  })

  it('keeps draining until a failed writer has exited', async () => {
    const exited = deferred()
    writer.mockRejectedValue(new GitHubCacheWriteError('GitHub cache write timed out', false))
    _internals.setOffMainWriterForTests(writer, () => exited.promise)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = runtime()

    persistGithubCache(r, 'routine')
    let drained = false
    const drain = drainGithubCacheWrites(r).then(() => {
      drained = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(drained).toBe(false)

    exited.resolve()
    await drain
    expect(drained).toBe(true)
  })

  it('does not re-arm after a save that ends inside maintenance', async () => {
    const pending = deferred()
    writer.mockReturnValue(pending.promise)
    const r = runtime()

    persistGithubCache(r, 'routine')
    r.profileMaintenancePending = true
    pending.reject(new GitHubCacheWriteError('disk I/O error', false))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await drainGithubCacheWrites(r)

    expect(r.githubCacheDirty).toBe(true)
    expect(r.githubCachePersistTimer).toBeNull()
  })

  it('commits a barrier save off main with barrier busyTimeout without opening SQLite on main', async () => {
    const pending = deferred()
    writer.mockReturnValue(pending.promise)
    const r = runtime({ quitFlushStarted: true })

    let finished = false
    const barrier = persistGithubCacheBarrier(r).then(() => {
      finished = true
    })
    await Promise.resolve()
    expect(finished).toBe(false)
    expect(openGitHubCacheRowsMock).not.toHaveBeenCalled()
    expect(writer).toHaveBeenCalledWith(
      '/profile/orca-data.json',
      [{ key: 'pr\u0000o/r#1', json: '{"fetchedAt":1}' }],
      { busyTimeoutMs: 500, importedLegacyFileHash: 'legacy-hash' }
    )

    pending.resolve()
    await barrier
    expect(finished).toBe(true)
    expect(r.githubCacheDirty).toBe(false)
    expect(r.githubCacheLegacyFileHash).toBeNull()
  })

  it('drains an in-flight routine save before committing newer dirty rows at a barrier', async () => {
    const routinePending = deferred()
    const barrierPending = deferred()
    writer.mockReturnValueOnce(routinePending.promise).mockReturnValueOnce(barrierPending.promise)
    const r = runtime()

    persistGithubCache(r, 'routine')
    r.githubCacheDirty = true
    const barrier = persistGithubCacheBarrier(r)
    await Promise.resolve()
    expect(writer).toHaveBeenCalledTimes(1)

    routinePending.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(writer).toHaveBeenCalledTimes(2)
    expect(writer).toHaveBeenNthCalledWith(
      2,
      '/profile/orca-data.json',
      [{ key: 'pr\u0000o/r#1', json: '{"fetchedAt":1}' }],
      { busyTimeoutMs: 500, importedLegacyFileHash: null }
    )

    barrierPending.resolve()
    await barrier
    expect(r.githubCacheDirty).toBe(false)
    expect(openGitHubCacheRowsMock).not.toHaveBeenCalled()
  })

  it('commits a maintenance barrier save off main even while profileMaintenancePending is set', async () => {
    const routinePending = deferred()
    const barrierPending = deferred()
    writer.mockReturnValueOnce(routinePending.promise).mockReturnValueOnce(barrierPending.promise)
    const r = runtime()

    persistGithubCache(r, 'routine')
    r.githubCacheDirty = true
    const barrier = persistGithubCacheBarrier(r)
    r.profileMaintenancePending = true
    routinePending.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(writer).toHaveBeenCalledTimes(2)

    barrierPending.resolve()
    await barrier
    expect(r.githubCacheDirty).toBe(false)
    expect(r.githubCachePersistTimer).toBeNull()
  })

  it('skips starting a barrier save if writes are frozen while draining', async () => {
    const routinePending = deferred()
    writer.mockReturnValue(routinePending.promise)
    const r = runtime()

    persistGithubCache(r, 'routine')
    r.githubCacheDirty = true
    const barrier = persistGithubCacheBarrier(r)
    r.writesFrozen = true
    routinePending.resolve()
    await barrier

    expect(writer).toHaveBeenCalledTimes(1)
    expect(r.githubCacheDirty).toBe(true)
  })
})
