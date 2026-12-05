import { EventEmitter } from 'node:events'
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { constants as zlibConstants, zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BigIntStats } from 'node:fs'
import { checkCodexRolloutStillIdleInGoneFolder } from '../../../workspaces/cleanup/chat-history/codex-rollout-last-cwd'
import {
  goneFolderKey,
  goneFolderOf
} from '../../../workspaces/cleanup/chat-history/deleted-workspace-folders'
import { measureCodexHistoryDiskUsage } from './codex-history-disk-usage-worker-entry'
import { createCodexHistoryCwdTally } from './codex-history-cwd-tally'
import { createCodexHistoryDiskUsageReader } from './codex-history-disk-usage-reader'
import {
  forgetCodexHistoryDiskUsage,
  getCodexHistoryDiskUsage,
  getDeletedWorkspaceCodexHistoryDiskUsage,
  releaseCodexHistoryDiskUsage
} from './codex-history-disk-usage'
import type * as WorkerThreadSpawn from '../../../worker-threads/worker-thread-spawn'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'

const spawnWorkerMock = vi.hoisted(() => vi.fn())
vi.mock('../../../worker-threads/worker-thread-spawn', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkerThreadSpawn>()
  return {
    ...actual,
    spawnWorkerThread: (...args: Parameters<typeof actual.spawnWorkerThread>) =>
      spawnWorkerMock.getMockImplementation()
        ? spawnWorkerMock(...args)
        : actual.spawnWorkerThread(...args)
  }
})

const OLD_MS = 1_762_000_000_000
const GRACE_CUTOFF_MS = 1_762_200_000_000
const FRESH_MS = 1_762_300_000_000
const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function uuid(n: number): string {
  return `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
}

function rolloutName(day: string, n: number, ext = '.jsonl'): string {
  return `rollout-2025-11-${day}T10-00-00-${uuid(n)}${ext}`
}

function sessionMetaLine(cwd: string, extra: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    `${JSON.stringify({
      timestamp: '2025-11-01T10:00:00.000Z',
      type: 'session_meta',
      payload: {
        id: uuid(99),
        session_id: uuid(99),
        timestamp: '2025-11-01T10:00:00.000Z',
        cwd,
        originator: 'codex_cli_rs',
        cli_version: '0.172.0',
        ...extra
      }
    })}\n${'x'.repeat(8192)}\n`
  )
}

function writeRollout(path: string, content: Buffer, old: boolean): number {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  const stamp = new Date(old ? OLD_MS : FRESH_MS)
  utimesSync(path, stamp, stamp)
  const stats = lstatSync(path, { bigint: true })
  return Number(process.platform === 'win32' ? stats.size : stats.blocks * 512n)
}

afterEach(() => {
  spawnWorkerMock.mockReset()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('codex history disk usage cwd tally invariants', () => {
  it('tallies sweep-eligible rollouts, dedupes owned links, and honors budgets', async () => {
    const root = makeTempDir('orca-codex-tally-')
    const homeA = join(root, 'home-a')
    const homeB = join(root, 'home-b')
    const importHome = join(root, 'import-home')
    const goneCwd = join(root, 'workspaces', 'repo', 'gone-ws')
    const liveCwd = join(root, 'workspaces', 'repo', 'live-ws')
    mkdirSync(liveCwd, { recursive: true })
    mkdirSync(join(homeA, 'thread-writer-locks'), { recursive: true })

    // 1. Plain eligible rollout.
    const plainBytes = writeRollout(
      join(homeA, 'sessions', '2025', '11', '01', rolloutName('01', 1)),
      sessionMetaLine(goneCwd),
      true
    )
    // 2. Compressed .jsonl.zst eligible rollout.
    const zstBytes = writeRollout(
      join(homeA, 'sessions', '2025', '11', '01', rolloutName('01', 2, '.jsonl.zst')),
      zstdCompressSync(sessionMetaLine(goneCwd)),
      true
    )
    // 3. Owned hard-linked rollout across homeA and homeB: counted ONCE.
    const ownedLinkA = join(homeA, 'sessions', '2025', '11', '01', rolloutName('01', 3))
    const ownedLinkB = join(homeB, 'sessions', '2025', '11', '01', rolloutName('01', 3))
    const ownedLinkBytes = writeRollout(ownedLinkA, sessionMetaLine(goneCwd), true)
    mkdirSync(dirname(ownedLinkB), { recursive: true })
    linkSync(ownedLinkA, ownedLinkB)

    // 4. Hard-linked between sessions and archived_sessions in owned home: counted ONCE.
    const archivedLinkS = join(homeA, 'sessions', '2025', '11', '01', rolloutName('01', 4))
    const archivedLinkA = join(homeA, 'archived_sessions', rolloutName('01', 4))
    const archivedLinkBytes = writeRollout(archivedLinkS, sessionMetaLine(goneCwd), true)
    mkdirSync(dirname(archivedLinkA), { recursive: true })
    linkSync(archivedLinkS, archivedLinkA)

    // 5. Separate unlinked copy in archived_sessions matched by a sessions rollout: both count.
    const twinSessionBytes = writeRollout(
      join(homeA, 'sessions', '2025', '11', '01', rolloutName('01', 5)),
      sessionMetaLine(goneCwd),
      true
    )
    const twinArchivedBytes = writeRollout(
      join(homeA, 'archived_sessions', rolloutName('01', 5)),
      sessionMetaLine(goneCwd),
      true
    )

    // --- Must NEVER count ---
    // 6. Externally hard-linked into protected importHome (nlink=2, only 1 owned link).
    const extLinkOwned = join(homeA, 'sessions', '2025', '11', '01', rolloutName('01', 6))
    const extLinkImport = join(importHome, 'sessions', '2025', '11', '01', rolloutName('01', 6))
    writeRollout(extLinkOwned, sessionMetaLine(goneCwd), true)
    mkdirSync(dirname(extLinkImport), { recursive: true })
    linkSync(extLinkOwned, extLinkImport)

    // 7. Only in protected importHome.
    writeRollout(
      join(importHome, 'sessions', '2025', '11', '01', rolloutName('01', 7)),
      sessionMetaLine(goneCwd),
      true
    )
    // 8. Fresh rollout (within grace period).
    writeRollout(
      join(homeA, 'sessions', '2025', '11', '01', rolloutName('01', 8)),
      sessionMetaLine(goneCwd),
      false
    )
    // 9. Non-user origin (subagent).
    writeRollout(
      join(homeA, 'sessions', '2025', '11', '01', rolloutName('01', 9)),
      sessionMetaLine(goneCwd, { source: 'subagent' }),
      true
    )
    // 10. Malformed header (skips only this file).
    writeRollout(
      join(homeA, 'sessions', '2025', '11', '01', rolloutName('01', 10)),
      Buffer.from('{not valid json\n'),
      true
    )
    // 11. Writer-locked rollout.
    writeRollout(
      join(homeA, 'sessions', '2025', '11', '01', rolloutName('01', 11)),
      sessionMetaLine(goneCwd),
      true
    )
    writeFileSync(join(homeA, 'thread-writer-locks', `${uuid(11)}.lock`), '')
    // 12. Orphan file in archived_sessions (no matching sessions rollout).
    writeRollout(
      join(homeA, 'archived_sessions', rolloutName('01', 12)),
      sessionMetaLine(goneCwd),
      true
    )
    // 13. Live workspace rollout (tallied under liveCwd, not goneCwd).
    const liveBytes = writeRollout(
      join(homeA, 'sessions', '2025', '11', '01', rolloutName('01', 13)),
      sessionMetaLine(liveCwd),
      true
    )
    // 14. Nested protected root inside an owned home (must NEVER count).
    const nestedProtected = join(homeA, 'sessions', '2025', '11', '02')
    writeRollout(join(nestedProtected, rolloutName('02', 14)), sessionMetaLine(goneCwd), true)

    const result = await measureCodexHistoryDiskUsage(
      [homeA, homeB, importHome],
      { maxEntries: 100_000, timeMs: 30_000 },
      process.platform,
      {
        sweepHomes: [homeA, homeB],
        protectedRoots: [importHome, nestedProtected],
        graceCutoffMs: GRACE_CUTOFF_MS
      }
    )

    expect(result.usage.complete).toBe(true)
    const byCwd = new Map(result.bytesByCwd)
    expect(byCwd.get(goneCwd)).toBe(
      plainBytes +
        zstBytes +
        ownedLinkBytes +
        archivedLinkBytes +
        twinSessionBytes +
        twinArchivedBytes
    )
    expect(byCwd.get(liveCwd)).toBe(liveBytes)

    // Pre-lock Codex fail-safe: without thread-writer-locks/, sweep keeps everything.
    rmSync(join(homeA, 'thread-writer-locks'), { recursive: true, force: true })
    const noLocks = await measureCodexHistoryDiskUsage(
      [homeA, homeB],
      { maxEntries: 100_000, timeMs: 30_000 },
      process.platform,
      {
        sweepHomes: [homeA, homeB],
        protectedRoots: [importHome],
        graceCutoffMs: GRACE_CUTOFF_MS
      }
    )
    expect(noLocks.bytesByCwd).toEqual([])

    // Budget stop returns complete:false with partial lower bound.
    mkdirSync(join(homeA, 'thread-writer-locks'), { recursive: true })
    // Unreadable writer-locks path in any owned home disables tally (matches sweep fail-safe).
    writeFileSync(join(homeB, 'thread-writer-locks'), 'not-a-dir')
    const unreadableLocks = await measureCodexHistoryDiskUsage(
      [homeA, homeB],
      { maxEntries: 100_000, timeMs: 30_000 },
      process.platform,
      {
        sweepHomes: [homeA, homeB],
        protectedRoots: [importHome],
        graceCutoffMs: GRACE_CUTOFF_MS
      }
    )
    expect(unreadableLocks.bytesByCwd).toEqual([])
    rmSync(join(homeB, 'thread-writer-locks'), { force: true })

    // Hard-linked rollouts on inode-0 filesystems cannot prove link ownership and are skipped.
    const inodelessTally = createCodexHistoryCwdTally(
      { sweepHomes: [homeA], protectedRoots: [], graceCutoffMs: GRACE_CUTOFF_MS },
      () => false,
      () => undefined
    )
    const stageInodeless = inodelessTally.beginFolder()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal BigIntStats for inode-0 hard-link case
    const inodelessStats = {
      nlink: 2n,
      ino: 0n,
      size: 128n,
      mtimeNs: BigInt(OLD_MS) * 1_000_000n
    } as unknown as BigIntStats
    await inodelessTally.observe(
      stageInodeless,
      'sessions',
      join(homeA, 'sessions', '2025', '11', '01', rolloutName('01', 1)),
      rolloutName('01', 1),
      null,
      inodelessStats,
      plainBytes
    )
    expect(stageInodeless.cwdBytes.size).toBe(0)
    expect(stageInodeless.linked.size).toBe(0)

    // Wide flat archived_sessions caps at admission without staging all files in the folder.
    const wideHome = join(root, 'wide-home')
    mkdirSync(join(wideHome, 'thread-writer-locks'), { recursive: true })
    for (let i = 1; i <= 12; i += 1) {
      writeRollout(
        join(wideHome, 'archived_sessions', rolloutName('01', 100 + i)),
        sessionMetaLine(goneCwd),
        true
      )
    }
    const cappedWide = await measureCodexHistoryDiskUsage(
      [wideHome],
      { maxEntries: 100_000, timeMs: 30_000 },
      process.platform,
      {
        sweepHomes: [wideHome],
        protectedRoots: [],
        graceCutoffMs: GRACE_CUTOFF_MS,
        caps: { maxTrackedEntries: 3 }
      }
    )
    expect(cappedWide.usage.complete).toBe(false)
    expect(cappedWide.usage.rollouts).toBeLessThan(12)

    const budgeted = await measureCodexHistoryDiskUsage(
      [homeA],
      { maxEntries: 12, timeMs: 30_000 },
      process.platform,
      {
        sweepHomes: [homeA],
        protectedRoots: [],
        graceCutoffMs: GRACE_CUTOFF_MS
      }
    )
    expect(budgeted.usage.complete).toBe(false)
  })

  it.each([
    { name: 'multiple frames that exceed the unpacked limit', expected: 'unreadable' },
    { name: 'a small frame without a declared content size', expected: 'eligible' }
  ] as const)('matches the sweep for $name', async ({ expected }) => {
    const home = makeTempDir('orca-codex-zstd-admission-')
    const cwd = join(home, 'gone')
    const gone = await goneFolderOf(cwd)
    if (gone === null) {
      throw new Error('Expected a missing workspace folder')
    }
    mkdirSync(join(home, 'thread-writer-locks'))
    const path = join(home, 'sessions', '2025', '11', '01', rolloutName('01', 1, '.jsonl.zst'))
    const meta = sessionMetaLine(cwd)
    let archive: Buffer
    if (expected === 'unreadable') {
      const paddingFrame = zstdCompressSync(Buffer.alloc(1024 * 1024, 32))
      archive = Buffer.concat([zstdCompressSync(meta), ...Array<Buffer>(64).fill(paddingFrame)])
    } else {
      archive = zstdCompressSync(meta, {
        params: { [zlibConstants.ZSTD_c_contentSizeFlag]: 0 }
      })
      expect(archive[4] & 0xe0).toBe(0)
    }
    const bytes = writeRollout(path, archive, true)

    expect(await checkCodexRolloutStillIdleInGoneFolder(path, goneFolderKey(gone), FRESH_MS)).toBe(
      expected
    )
    const result = await measureCodexHistoryDiskUsage(
      [home],
      { maxEntries: 100, timeMs: 30_000 },
      process.platform,
      { sweepHomes: [home], protectedRoots: [], graceCutoffMs: GRACE_CUTOFF_MS }
    )
    expect(result.usage.complete).toBe(true)
    expect(result.bytesByCwd).toEqual(expected === 'eligible' ? [[cwd, bytes]] : [])
  })

  it('admits a third distinct cwd when the staged and committed keys overlap', () => {
    const home = makeTempDir('orca-codex-tally-overlap-')
    mkdirSync(join(home, 'thread-writer-locks'))
    const tally = createCodexHistoryCwdTally(
      {
        sweepHomes: [home],
        protectedRoots: [],
        graceCutoffMs: GRACE_CUTOFF_MS,
        caps: { maxDistinctCwds: 3 }
      },
      () => false,
      (error) => {
        throw error
      }
    )
    const [a, b, c] = ['a', 'b', 'c'].map((name) => join(home, name))
    const stages = [
      [a, b],
      [a, c]
    ]
    for (const [index, cwds] of stages.entries()) {
      const stage = tally.beginFolder()
      for (const [offset, cwd] of cwds.entries()) {
        const name = rolloutName('01', index * 2 + offset)
        const path = join(home, name)
        writeRollout(path, sessionMetaLine(cwd), true)
        tally.observe(stage, 'sessions', path, name, null, lstatSync(path, { bigint: true }), 1)
      }
      expect(tally.commitFolder(stage)).toBe(true)
    }
    expect(tally.finalize()).toEqual({
      bytesByCwd: [
        [a, 2],
        [b, 1],
        [c, 1]
      ],
      capped: false
    })
  })

  it('recovers after helper worker dies mid-operation and stops on last release', async () => {
    const root = makeTempDir('orca-codex-worker-death-')
    const repoPath = join(root, 'repo')
    const workspaceDir = join(root, 'workspaces')
    const workspaceParent = join(workspaceDir, 'repo')
    const goneCwd = join(workspaceParent, 'gone-ws')
    mkdirSync(repoPath, { recursive: true })
    mkdirSync(workspaceParent, { recursive: true })

    // Reader keeps walk alive while a second consumer remains, and aborts on last release.
    const reader = createCodexHistoryDiskUsageReader(0)
    let aborted = false
    const pending = reader.read(
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted = true
            reject(new Error('aborted'))
          })
        }),
      'c1'
    )
    const joined = reader.read(() => Promise.reject(new Error('should share')), 'c2')
    reader.release('c1')
    expect(aborted).toBe(false)
    reader.release('c2')
    expect(aborted).toBe(true)
    await expect(Promise.allSettled([pending, joined])).resolves.toHaveLength(2)

    // Worker death mid-operation: rejects cleanly and the next read spawns a fresh worker and succeeds.
    type FakeWorker = EventEmitter & {
      postMessage: ReturnType<typeof vi.fn>
      terminate: ReturnType<typeof vi.fn>
    }
    const makeFakeWorker = (): FakeWorker =>
      Object.assign(new EventEmitter(), {
        postMessage: vi.fn(),
        terminate: vi.fn(async () => 0)
      })
    const dyingWorker = makeFakeWorker()
    dyingWorker.postMessage.mockImplementation(() => {
      queueMicrotask(() => dyingWorker.emit('exit', 1))
    })
    const healthyWorker = makeFakeWorker()
    healthyWorker.postMessage.mockImplementation((req: { id: number }) => {
      queueMicrotask(() => {
        healthyWorker.emit('message', {
          id: req.id,
          ok: true,
          usage: { bytes: 12 * 1024 ** 3, rollouts: 100, complete: true },
          bytesByCwd: [[goneCwd, 4 * 1024 ** 3]]
        })
      })
    })
    spawnWorkerMock.mockReturnValueOnce(dyingWorker).mockReturnValueOnce(healthyWorker)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RuntimeStore fixture for gone-folder check
    const store = {
      getSettings: () => ({
        deleteAgentTranscriptsWithWorkspace: false,
        workspaceDir,
        nestWorkspaces: true
      }),
      getRepos: () => [{ id: 'r1', path: repoPath, worktreeBasePath: workspaceDir }],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => []
    } as unknown as RuntimeStore

    await expect(getDeletedWorkspaceCodexHistoryDiskUsage(store, 'w1')).rejects.toThrow(/exited/)
    releaseCodexHistoryDiskUsage('w1')
    const recovered = await getDeletedWorkspaceCodexHistoryDiskUsage(store, 'w2')
    expect(recovered).toEqual({
      bytes: 12 * 1024 ** 3,
      rollouts: 100,
      complete: true,
      freeableBytes: 4 * 1024 ** 3
    })

    // Aborting a notice walk while a Settings total walk waits lets the queued walk retire cleanly and succeed.
    forgetCodexHistoryDiskUsage()
    let finishRetire!: () => void
    healthyWorker.postMessage.mockImplementation(() => undefined)
    healthyWorker.terminate.mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          finishRetire = () => {
            healthyWorker.emit('exit', 1)
            resolve(1)
          }
        })
    )
    const afterRetireWorker = makeFakeWorker()
    afterRetireWorker.postMessage.mockImplementation((req: { id: number }) => {
      queueMicrotask(() => {
        afterRetireWorker.emit('message', {
          id: req.id,
          ok: true,
          usage: { bytes: 9 * 1024 ** 3, rollouts: 50, complete: true }
        })
      })
    })
    spawnWorkerMock.mockReturnValueOnce(afterRetireWorker)

    const abortedNotice = getDeletedWorkspaceCodexHistoryDiskUsage(store, 'notice-1')
    await vi.waitFor(() => expect(healthyWorker.postMessage).toHaveBeenCalledTimes(2))
    const queuedTotal = getCodexHistoryDiskUsage({}, 'settings-1')
    releaseCodexHistoryDiskUsage('notice-1')
    await expect(abortedNotice).rejects.toThrow()
    finishRetire()
    await expect(queuedTotal).resolves.toEqual({
      bytes: 9 * 1024 ** 3,
      rollouts: 50,
      complete: true
    })
  })
})
