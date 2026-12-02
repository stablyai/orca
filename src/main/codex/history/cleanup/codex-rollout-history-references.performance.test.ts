// Guards STA-21402 (follow-up to PR #53899): the pre-scan archive snapshot and workspace-local
// archive filter must use names-only readdir (no withFileTypes, zero per-entry stat/lstat) at N
// and 10N archived files so DT_UNKNOWN filesystems pay zero added metadata probes per sweep.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findUnseenSwitchedArchiveRoots } from './codex-rollout-archive-snapshot'
import { createCodexRolloutHistoryReferences } from './codex-rollout-history-references'
import { buildWorkspaceLocalReferences } from './codex-rollout-workspace-references'

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof fsPromises>()
  return {
    ...real,
    readdir: vi.fn(real.readdir),
    lstat: vi.fn(real.lstat),
    stat: vi.fn(real.stat)
  }
})

const WRITTEN = new Date('2026-01-01T12:00:00.000Z')
const uuid = (n: number): string => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
const NAMED = (n: number): string => `rollout-2026-11-01T10-00-00-${uuid(n)}.jsonl`

function paginatedRollout(cwd: string): string {
  return `${JSON.stringify({
    type: 'session_meta',
    payload: {
      session_id: 's',
      id: 'thread',
      timestamp: WRITTEN.toISOString(),
      cwd,
      originator: 'codex_cli_rs',
      cli_version: '0.172.0',
      history_mode: 'paginated'
    }
  })}\n`
}

function write(path: string, contents: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
  utimesSync(path, WRITTEN, WRITTEN)
  return path
}

let root: string | undefined

afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
    root = undefined
  }
})

function buildArchiveFixture(count: number): {
  home: string
  target: string
  archivedReal: string
  cachePath: string
} {
  root = mkdtempSync(join(tmpdir(), `orca-codex-archive-perf-${count}-`))
  const home = join(root, 'codex')
  const target = write(
    join(home, 'sessions', '2026', '11', '01', NAMED(1)),
    paginatedRollout('/gone')
  )
  const body = paginatedRollout('/live')
  const archivedDir = join(home, 'archived_sessions')
  mkdirSync(archivedDir, { recursive: true })
  for (let i = 0; i < count; i++) {
    writeFileSync(join(archivedDir, NAMED(10_000 + i)), body)
  }
  return {
    home,
    target,
    archivedReal: realpathSync(archivedDir),
    cachePath: join(root, 'codex-rollout-history-bases.json')
  }
}

describe('codex archive snapshot names-only readdir contract', () => {
  it('uses names-only readdir with zero per-entry stat/lstat at N and 10N archived files', async () => {
    const readdirSpy = vi.mocked(fsPromises.readdir)
    const lstatSpy = vi.mocked(fsPromises.lstat)
    const statSpy = vi.mocked(fsPromises.stat)

    for (const count of [25, 250]) {
      const { home, target, archivedReal, cachePath } = buildArchiveFixture(count)

      // 1. Backfill fork index scan across two aliases of the same canonical home.
      readdirSpy.mockClear()
      lstatSpy.mockClear()
      statSpy.mockClear()

      const references = createCodexRolloutHistoryReferences(cachePath)
      expect(await references.scan([home, join(home, '.')])).toBe(true)

      const archivedReaddirs = readdirSpy.mock.calls.filter(([dir]) => dir === archivedReal)
      expect(archivedReaddirs).toHaveLength(2)
      // Pre-scan snapshot MUST be names-only (no { withFileTypes: true }).
      expect(archivedReaddirs[0][1]).toBeUndefined()
      expect(lstatSpy).toHaveBeenCalledTimes(0)
      expect(statSpy).toHaveBeenCalledTimes(0)

      // 2. Workspace-local reference builder with N / 10N unrelated archived files.
      readdirSpy.mockClear()
      lstatSpy.mockClear()
      statSpy.mockClear()

      const localRefs = await buildWorkspaceLocalReferences(
        [{ agent: 'codex', filePath: target }],
        [home],
        new Map()
      )
      expect(await localRefs.scan([home])).toBe(true)

      const workspaceArchivedReaddirs = readdirSpy.mock.calls.filter(
        ([dir]) => dir === join(home, 'archived_sessions')
      )
      expect(workspaceArchivedReaddirs).toHaveLength(1)
      expect(workspaceArchivedReaddirs[0][1]).toBeUndefined()
      expect(lstatSpy).toHaveBeenCalledTimes(0)
      expect(statSpy).toHaveBeenCalledTimes(0)

      rmSync(root!, { recursive: true, force: true })
      root = undefined
    }
  })

  it('keeps files and never fails open when pre-scan archive readdir throws EIO', async () => {
    const readdirSpy = vi.mocked(fsPromises.readdir)
    const { home, archivedReal, cachePath } = buildArchiveFixture(5)
    readdirSpy.mockClear()
    // The first readdir in scan() is the pre-scan names-only snapshot of archived_sessions.
    readdirSpy.mockRejectedValueOnce(Object.assign(new Error('i/o error'), { code: 'EIO' }))

    const references = createCodexRolloutHistoryReferences(cachePath)
    expect(await references.scan([home])).toBe(false)
    expect(readdirSpy.mock.calls[0]?.[0]).toBe(archivedReal)
    expect(readdirSpy.mock.calls[0]?.[1]).toBeUndefined()
    expect(await references.getIncompleteReasons?.()).toEqual(['readError'])
    // Subsequent scans in the same sweep must stay incomplete.
    expect(await references.scan([home])).toBe(false)
  })

  it('deduplicates switched canonical prePath across aliases at N and 10N archived files', () => {
    for (const count of [25, 250]) {
      const rolloutNames = new Set<string>()
      const seenIds = new Set<string>()
      for (let i = 0; i < count; i++) {
        rolloutNames.add(NAMED(20_000 + i))
        seenIds.add(uuid(20_000 + i))
      }
      const hasSpy = vi.spyOn(seenIds, 'has')
      const prePath = '/canonical/archive-a'
      const rawToPrePath = new Map([
        ['/alias-1/archived_sessions', prePath],
        ['/alias-2/archived_sessions', prePath],
        ['/alias-3/archived_sessions', prePath],
        ['/alias-4/archived_sessions', prePath]
      ])
      const finalPathByRawRoot = new Map([
        ['/alias-1/archived_sessions', '/canonical/archive-b'],
        ['/alias-2/archived_sessions', '/canonical/archive-b'],
        ['/alias-3/archived_sessions', '/canonical/archive-b'],
        ['/alias-4/archived_sessions', '/canonical/archive-b']
      ])
      const archiveSnapshot = {
        complete: true,
        snapshotsByPath: new Map([[prePath, { path: prePath, rolloutNames }]]),
        rawToPrePath
      }

      const unseenAllSeen = findUnseenSwitchedArchiveRoots({
        archiveSnapshot,
        finalPathByRawRoot,
        seen: seenIds
      })
      expect(unseenAllSeen).toEqual([])
      expect(hasSpy).toHaveBeenCalledTimes(count)

      // Control: removing one ID from seen still flags prePath once across all 4 aliases.
      seenIds.delete(uuid(20_000))
      const unseenMissing = findUnseenSwitchedArchiveRoots({
        archiveSnapshot,
        finalPathByRawRoot,
        seen: seenIds
      })
      expect(unseenMissing).toEqual([prePath])
    }
  })
})
