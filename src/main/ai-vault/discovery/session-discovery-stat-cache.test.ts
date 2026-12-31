import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as wslFs from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { codexRolloutHardlinkIdentity } from '../scanners/codex/codex-session-root-dedup'
import { discoverFiles } from './session-scanner-discovery'
import {
  SessionDiscoveryStatCache,
  type SessionCommittedStat
} from './session-discovery-stat-cache'

const QUIET_MS = Date.parse('2026-05-01T10:00:00.000Z')
const QUIET_CUTOFF_MS = Date.parse('2026-05-02T10:00:00.000Z')

describe('SessionDiscoveryStatCache WSL dev=0 and leaf directory invariants', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-stat-cache-'))
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('reuses dev=0 files with a non-zero inode without fabricating nlink=2, while rejecting (0, 0)', () => {
    const dir = join(root, 'wsl-day')
    const wslPath = join(dir, 'rollout-wsl.jsonl')
    const nativePath = join(dir, 'rollout-native.jsonl')
    const syntheticZeroPath = join(dir, 'rollout-zero.jsonl')
    const committed = new Map<string, SessionCommittedStat>([
      [wslPath, { mtimeMs: QUIET_MS, sizeBytes: 120, identity: { dev: 0, ino: 319056 } }],
      [nativePath, { mtimeMs: QUIET_MS, sizeBytes: 240, identity: { dev: 42, ino: 319056 } }],
      [syntheticZeroPath, { mtimeMs: QUIET_MS, sizeBytes: 360, identity: { dev: 0, ino: 0 } }]
    ])

    const cache = new SessionDiscoveryStatCache((filePath) => committed.get(filePath))
    cache.beginPass(QUIET_CUTOFF_MS, false)
    cache.observeDirectory(dir, { dev: 0, ino: 7001, mtimeMs: QUIET_MS })
    cache.endPass()

    cache.beginPass(QUIET_CUTOFF_MS, true)
    cache.observeDirectory(dir, { dev: 0, ino: 7001, mtimeMs: QUIET_MS })

    const wslReused = cache.reusable(wslPath)
    expect(wslReused?.file.dev).toBe(0)
    expect(wslReused?.file.ino).toBe(319056)
    expect(wslReused?.file.nlink).toBeUndefined()
    // Without synthetic nlink=2, dev=0 files never risk false hardlink dedup across volumes.
    expect(codexRolloutHardlinkIdentity(wslReused!.file)).toBeNull()

    const nativeReused = cache.reusable(nativePath)
    expect(nativeReused?.file.dev).toBe(42)
    expect(nativeReused?.file.ino).toBe(319056)
    expect(nativeReused?.file.nlink).toBe(2)
    expect(codexRolloutHardlinkIdentity(nativeReused!.file)).toBe('42:319056')

    expect(cache.reusable(syntheticZeroPath)).toBeUndefined()
    cache.endPass()

    // Swapping the directory to a different inode with the same mtime must invalidate quiet-file reuse.
    cache.beginPass(QUIET_CUTOFF_MS, true)
    cache.observeDirectory(dir, { dev: 0, ino: 7002, mtimeMs: QUIET_MS })
    expect(cache.reusable(wslPath)).toBeUndefined()
    expect(cache.reusable(nativePath)).toBeUndefined()
    cache.endPass()
  })

  it('refuses to cache leaf listings whose ctime is inside the granularity window and invalidates on mutation', async () => {
    const leafDir = join(root, 'day-single')
    await mkdir(leafDir, { recursive: true })
    const quietFile = join(leafDir, 'only.jsonl')
    const quietDate = new Date(QUIET_MS)
    await writeFile(quietFile, '{"a":1}\n')
    await utimes(quietFile, quietDate, quietDate)
    await utimes(leafDir, quietDate, quietDate)

    const seed = await discoverFiles({
      rootDir: leafDir,
      limit: 50,
      agent: 'codex',
      issues: [],
      extensions: ['.jsonl']
    })
    const seedFile = seed.files.find((f) => f.path === quietFile)!
    const committed = new Map<string, SessionCommittedStat>([
      [
        quietFile,
        {
          mtimeMs: seedFile.mtimeMs,
          sizeBytes: seedFile.sizeBytes ?? null,
          identity:
            seedFile.dev !== undefined && seedFile.ino !== undefined
              ? { dev: seedFile.dev, ino: seedFile.ino }
              : null
        }
      ]
    ])

    const statCache = new SessionDiscoveryStatCache((filePath) => committed.get(filePath))
    const runPass = async (reuse: boolean) => {
      statCache.beginPass(QUIET_CUTOFF_MS, reuse)
      const discovery = await discoverFiles({
        rootDir: leafDir,
        limit: 50,
        agent: 'codex',
        issues: [],
        extensions: ['.jsonl'],
        statCache
      })
      statCache.endPass()
      return discovery
    }

    // Anchor Date relative to the directory's real ctime before Pass 1 so scheduler pauses cannot flake.
    const dirCtimeMs = (await stat(leafDir)).ctimeMs
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(dirCtimeMs + 500)

    // Fresh ctime (500ms old) is inside the granularity window, so entries are not cached yet.
    await runPass(true)
    statCache.beginPass(QUIET_CUTOFF_MS, true)
    expect(statCache.canProbeCachedDirectory(leafDir)).toBe(false)
    statCache.endPass()

    // Once ctime ages past the granularity window, leaf listing caching activates.
    vi.setSystemTime(dirCtimeMs + 10_000)
    await runPass(true)
    statCache.beginPass(QUIET_CUTOFF_MS, true)
    expect(statCache.canProbeCachedDirectory(leafDir)).toBe(true)
    statCache.endPass()

    // Adding a file invalidates the cached listing immediately on the next warm pass.
    const addedFile = join(leafDir, 'added.jsonl')
    await writeFile(addedFile, '{"b":2}\n')
    const afterAdd = await runPass(true)
    expect(afterAdd.files.map((f) => f.path).sort()).toEqual([addedFile, quietFile].sort())
  })

  it('rejects caching a stale listing when a file is added between readdir and a delayed stat', async () => {
    const leafDir = join(root, 'day-delayed-stat')
    await mkdir(leafDir, { recursive: true })
    const quietFile = join(leafDir, 'a.jsonl')
    const quietDate = new Date(QUIET_MS)
    await writeFile(quietFile, '{"a":1}\n')
    await utimes(quietFile, quietDate, quietDate)
    await utimes(leafDir, quietDate, quietDate)

    const seed = await discoverFiles({
      rootDir: leafDir,
      limit: 50,
      agent: 'codex',
      issues: [],
      extensions: ['.jsonl']
    })
    const seedFile = seed.files.find((f) => f.path === quietFile)!
    const committed = new Map<string, SessionCommittedStat>([
      [
        quietFile,
        {
          mtimeMs: seedFile.mtimeMs,
          sizeBytes: seedFile.sizeBytes ?? null,
          identity:
            seedFile.dev !== undefined && seedFile.ino !== undefined
              ? { dev: seedFile.dev, ino: seedFile.ino }
              : null
        }
      ]
    ])

    const addedFile = join(leafDir, 'b.jsonl')
    const realStat = wslFs.wslGatedStat
    let injectedDelay = false
    vi.spyOn(wslFs, 'wslGatedStat').mockImplementation(async (targetPath, ...rest) => {
      if (!injectedDelay && targetPath === leafDir) {
        injectedDelay = true
        // Simulate b.jsonl created right after readdir, then stat delayed 3s past the 2s granularity window.
        await writeFile(addedFile, '{"b":2}\n')
        const st = await realStat(targetPath, ...rest)
        vi.setSystemTime(Math.max(st.mtimeMs, st.ctimeMs) + 3_000)
        return st
      }
      return realStat(targetPath, ...rest)
    })

    const initialCtimeMs = (await stat(leafDir)).ctimeMs
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(initialCtimeMs - 10)

    const statCache = new SessionDiscoveryStatCache((filePath) => committed.get(filePath))
    statCache.beginPass(QUIET_CUTOFF_MS, true)
    await discoverFiles({
      rootDir: leafDir,
      limit: 50,
      agent: 'codex',
      issues: [],
      extensions: ['.jsonl'],
      statCache
    })
    statCache.endPass()

    // Listing started before b.jsonl existed, so the stale [a.jsonl] listing must not be cached.
    statCache.beginPass(QUIET_CUTOFF_MS, true)
    expect(statCache.canProbeCachedDirectory(leafDir)).toBe(false)
    const nextPass = await discoverFiles({
      rootDir: leafDir,
      limit: 50,
      agent: 'codex',
      issues: [],
      extensions: ['.jsonl'],
      statCache
    })
    statCache.endPass()
    expect(nextPass.files.map((f) => f.path).sort()).toEqual([quietFile, addedFile].sort())
  })

  it('drops cached leaf entries across a full sweep even when directory stamp is unchanged', async () => {
    const leafDir = join(root, 'day-sweep')
    await mkdir(leafDir, { recursive: true })
    const quietFile = join(leafDir, 'only.jsonl')
    const quietDate = new Date(QUIET_MS)
    await writeFile(quietFile, '{"a":1}\n')
    await utimes(quietFile, quietDate, quietDate)
    await utimes(leafDir, quietDate, quietDate)

    const seed = await discoverFiles({
      rootDir: leafDir,
      limit: 50,
      agent: 'codex',
      issues: [],
      extensions: ['.jsonl']
    })
    const seedFile = seed.files.find((f) => f.path === quietFile)!
    const committed = new Map<string, SessionCommittedStat>([
      [
        quietFile,
        {
          mtimeMs: seedFile.mtimeMs,
          sizeBytes: seedFile.sizeBytes ?? null,
          identity:
            seedFile.dev !== undefined && seedFile.ino !== undefined
              ? { dev: seedFile.dev, ino: seedFile.ino }
              : null
        }
      ]
    ])

    // Freeze the directory's reported stamp across the sweep so only stripping cached Dirents can expose the change.
    const realStat = wslFs.wslGatedStat
    const frozenDirStat = await realStat(leafDir, 'scan')
    vi.spyOn(wslFs, 'wslGatedStat').mockImplementation(async (targetPath, ...rest) =>
      targetPath === leafDir ? frozenDirStat : realStat(targetPath, ...rest)
    )

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 10_000)

    const statCache = new SessionDiscoveryStatCache((filePath) => committed.get(filePath))
    const runPass = async (reuse: boolean) => {
      statCache.beginPass(QUIET_CUTOFF_MS, reuse)
      const discovery = await discoverFiles({
        rootDir: leafDir,
        limit: 50,
        agent: 'codex',
        issues: [],
        extensions: ['.jsonl'],
        statCache
      })
      statCache.endPass()
      return discovery
    }

    await runPass(true)
    statCache.beginPass(QUIET_CUTOFF_MS, true)
    expect(statCache.canProbeCachedDirectory(leafDir)).toBe(true)
    statCache.endPass()

    // Mutate directory contents while keeping the reported directory stamp identical across a full sweep.
    const secondFile = join(leafDir, 'second.jsonl')
    await writeFile(secondFile, '{"second":true}\n')
    await runPass(false)

    // With reuse enabled again, the cached Dirent list must have been discarded by the full sweep.
    statCache.beginPass(QUIET_CUTOFF_MS, true)
    expect(statCache.canProbeCachedDirectory(leafDir)).toBe(false)
    statCache.endPass()

    // Next warm pass must relist and discover second.jsonl instead of replaying stale cached entries.
    const afterSweepWarm = await runPass(true)
    expect(afterSweepWarm.files.map((f) => f.path).sort()).toEqual([quietFile, secondFile].sort())
  })
})
