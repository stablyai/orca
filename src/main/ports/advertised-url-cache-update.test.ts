import { describe, expect, it } from 'vitest'
import { considerAdvertisedUrl, type CachedAdvertisedUrl } from './advertised-url-cache-update'
import { AdvertisedUrlWatcher } from './advertised-url-watcher'
import type { CacheKey, ListenerScanState } from './advertised-url-parsing'

function makeArgs(
  url: string,
  ptyId: string,
  timestamp: number,
  cache: Map<CacheKey, CachedAdvertisedUrl>
) {
  return {
    url: new URL(url),
    ptyId,
    worktreeId: 'wt',
    timestamp,
    cache,
    validationBaselines: new Map<CacheKey, ListenerScanState>(),
    startupAbsentAllowances: new Set<CacheKey>(),
    currentScanState: undefined,
    maxCacheEntries: 256
  }
}

describe('considerAdvertisedUrl', () => {
  it("another terminal's print fills an empty slot but never replaces the server's origin", () => {
    const cache = new Map<CacheKey, CachedAdvertisedUrl>()
    expect(
      considerAdvertisedUrl(makeArgs('http://localhost:3000', 'pty-server', 1, cache))
    ).toEqual([{ worktreeId: 'wt', port: 3000 }])
    // A second terminal prints `http://api:3000` (a compose file, docs, curl output).
    expect(considerAdvertisedUrl(makeArgs('http://api:3000', 'pty-cat', 2, cache))).toEqual([])
    expect(cache.get('wt::3000')?.origin).toBe('http://localhost:3000')
    expect(cache.get('wt::3000')?.ptyId).toBe('pty-server')
  })

  it("a different PTY cannot win the slot on recency, the owning PTY's own print can", () => {
    const cache = new Map<CacheKey, CachedAdvertisedUrl>()
    considerAdvertisedUrl(makeArgs('http://localhost:3000', 'pty-a', 1, cache))
    // Same host rank, newer timestamp: recency alone must not take the slot.
    considerAdvertisedUrl(makeArgs('http://127.0.0.1:3000', 'pty-b', 2, cache))
    expect(cache.get('wt::3000')?.origin).toBe('http://localhost:3000')
    // The owning server itself switches protocol; its print replaces freely.
    considerAdvertisedUrl(makeArgs('https://localhost:3000', 'pty-a', 3, cache))
    expect(cache.get('wt::3000')?.origin).toBe('https://localhost:3000')
  })

  it("keeps PR #2534: the server's own custom host still outranks its earlier localhost print", () => {
    const cache = new Map<CacheKey, CachedAdvertisedUrl>()
    considerAdvertisedUrl(makeArgs('http://localhost:3001', 'pty-server', 1, cache))
    considerAdvertisedUrl(makeArgs('https://dev.example.test:3001/', 'pty-server', 2, cache))
    expect(cache.get('wt::3001')?.origin).toBe('https://dev.example.test:3001')
  })

  it('an unrelated URL still surfaces while the slot is empty', () => {
    const cache = new Map<CacheKey, CachedAdvertisedUrl>()
    expect(
      considerAdvertisedUrl(makeArgs('https://staging.example.com:3000', 'pty-docs', 1, cache))
    ).toEqual([{ worktreeId: 'wt', port: 3000 }])
    expect(cache.get('wt::3000')?.origin).toBe('https://staging.example.com:3000')
  })
})

describe('AdvertisedUrlWatcher cross-PTY ownership', () => {
  it('the slot frees after the owning PTY unbinds and another PTY can claim it', () => {
    const watcher = new AdvertisedUrlWatcher()
    watcher.bindPty('pty-a', 'wt')
    watcher.bindPty('pty-b', 'wt')
    watcher.ingest('pty-a', 'listening on http://localhost:3000\n', 1)
    watcher.ingest('pty-b', 'read the compose: http://api:3000\n', 2)
    expect(watcher.lookup('wt', 3000)?.origin).toBe('http://localhost:3000')
    watcher.ingest('pty-b', 'read the compose: http://api:3000\n', 3)
    expect(watcher.lookup('wt', 3000)?.origin).toBe('http://localhost:3000')
    watcher.unbindPty('pty-a')
    expect(watcher.lookup('wt', 3000)).toBeUndefined()
    watcher.ingest('pty-b', 'read the compose: http://api:3000\n', 4)
    expect(watcher.lookup('wt', 3000)?.origin).toBe('http://api:3000')
  })
})
