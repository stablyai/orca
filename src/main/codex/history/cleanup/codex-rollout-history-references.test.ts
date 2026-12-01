import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import type * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkPendingRolloutStat } from './codex-rollout-history-base-header'
import { createCodexRolloutHistoryReferences } from './codex-rollout-history-references'
import * as pathProbes from './codex-rollout-path-probes'
import { deleteCodexRolloutsPermanently } from './codex-rollout-permanent-delete'

let onReaddir: ((folder: string) => void) | null = null
let onReaddirAttempt: ((folder: string) => void) | null = null
let onOpen: ((path: string) => void) | null = null
let onLstat: ((path: string) => void) | null = null

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof fsPromises>()
  return {
    ...real,
    readdir: vi.fn(async (...args: Parameters<typeof real.readdir>) => {
      onReaddirAttempt?.(String(args[0]))
      const entries = await real.readdir(...args)
      onReaddir?.(String(args[0]))
      return entries
    }),
    open: vi.fn(async (...args: Parameters<typeof real.open>) => {
      onOpen?.(String(args[0]))
      return real.open(...args)
    }),
    lstat: vi.fn(async (...args: Parameters<typeof real.lstat>) => {
      onLstat?.(String(args[0]))
      return real.lstat(...args)
    })
  }
})

const WRITTEN = new Date('2026-01-01T12:00:00.000Z')
const DATED = ['sessions', '2026', '11', '01']
const NUMBERED_NAME = (date: string, index: number): string =>
  `rollout-${date}T10-00-00-${String(index).padStart(8, '0')}-0000-4000-8000-000000000000.jsonl`

let root: string
const restoreModes: string[] = []

afterEach(() => {
  onReaddir = null
  onReaddirAttempt = null
  onOpen = null
  onLstat = null
  for (const path of restoreModes.splice(0)) {
    chmodSync(path, 0o700)
  }
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
})

function write(path: string, contents: string | Buffer): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
  utimesSync(path, WRITTEN, WRITTEN)
  return path
}

function rollout(id: string, cwd: string, parentId?: string): string {
  const payload = parentId
    ? {
        session_id: id,
        id,
        timestamp: WRITTEN.toISOString(),
        cwd,
        originator: 'codex_cli_rs',
        cli_version: '0.172.0',
        history_mode: 'paginated',
        history_base: { thread_id: parentId, end_ordinal_exclusive: 1, end_byte_offset: 10 }
      }
    : {
        session_id: id,
        id,
        timestamp: WRITTEN.toISOString(),
        cwd,
        originator: 'codex_cli_rs',
        cli_version: '0.172.0'
      }
  return `${JSON.stringify({ type: 'session_meta', payload })}\n`
}

function exists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

describe('codex rollout history reference index safety and caps', () => {
  it('follows a vanished archived fork back into an already-walked dated folder', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-refs-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    const oldFolder = join(home, ...DATED)
    const archived = join(home, 'archived_sessions')

    const parentId = '00000001-0000-4000-8000-000000000000'
    const forkId = '00000002-0000-4000-8000-000000000000'
    const parent = write(
      join(oldFolder, NUMBERED_NAME('2026-11-01', 1)),
      rollout(parentId, '/gone')
    )
    const forkName = NUMBERED_NAME('2026-11-01', 2)
    const archivedFork = write(join(archived, forkName), rollout(forkId, '/live', parentId))
    const unarchivedFork = join(oldFolder, forkName)

    let sessionsRootWalks = 0
    let moved = false
    onReaddir = (folder) => {
      if (folder.endsWith('/sessions') || folder.endsWith('\\sessions')) {
        sessionsRootWalks += 1
      }
      if (!moved && folder.endsWith('archived_sessions') && exists(archivedFork)) {
        moved = true
        renameSync(archivedFork, unarchivedFork)
      }
    }

    const result = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: parent }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] })
    )

    expect(moved).toBe(true)
    expect(sessionsRootWalks).toBe(1)
    expect(result.deleted).toBe(0)
    expect(exists(parent)).toBe(true)
    expect(exists(unarchivedFork)).toBe(true)
  })

  // Windows chmod does not restrict directory reads for the current owner.
  it.skipIf(process.platform === 'win32')(
    'throttles retries of blockingPending behind PENDING_RETRY_MS across repeated calls',
    async () => {
      root = mkdtempSync(join(tmpdir(), 'orca-codex-refs-'))
      const home = join(root, 'codex')
      const blockedFolder = join(home, 'sessions', '2026', '11', '02')
      mkdirSync(blockedFolder, { recursive: true })
      chmodSync(blockedFolder, 0o000)
      restoreModes.push(blockedFolder)

      let blockedReads = 0
      onReaddirAttempt = (folder) => {
        if (folder.endsWith(join('2026', '11', '02'))) {
          blockedReads += 1
        }
      }

      const references = createCodexRolloutHistoryReferences(join(root, 'bases.json'))
      for (let attempt = 0; attempt < 10; attempt += 1) {
        expect(await references.prepare([home])).toBe(false)
      }

      expect(blockedReads).toBe(1)
    }
  )

  // Unlinks 64 rollouts in today's folder with real 100 ms per-unlink folder settle waits (~7 s).
  it('caps own unlinks in recent folders at 64 while older dated folders proceed', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-refs-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

    // ast-grep-ignore: test-no-wall-clock -- matches real filesystem mtime and recentDates() for settle waits
    const now = new Date()
    const todayParts = [
      String(now.getFullYear()),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0')
    ]
    const todayDate = todayParts.join('-')
    const todayFolder = join(home, 'sessions', ...todayParts)
    const oldFolder = join(home, ...DATED)
    mkdirSync(todayFolder, { recursive: true })
    mkdirSync(oldFolder, { recursive: true })

    const todayTargets = Array.from({ length: 66 }, (_, index) => {
      const id = `${String(index + 1).padStart(8, '0')}-0000-4000-8000-000000000000`
      return write(join(todayFolder, NUMBERED_NAME(todayDate, index + 1)), rollout(id, '/gone'))
    })
    const oldTargets = Array.from({ length: 2 }, (_, index) => {
      const id = `${String(index + 101).padStart(8, '0')}-0000-4000-8000-000000000000`
      return write(join(oldFolder, NUMBERED_NAME('2026-11-01', index + 101)), rollout(id, '/gone'))
    })
    utimesSync(todayFolder, WRITTEN, WRITTEN)

    const infoLogs: string[] = []
    vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      infoLogs.push(args.map(String).join(' '))
    })
    const keptReasons: string[] = []
    const references = createCodexRolloutHistoryReferences(
      join(root, 'user-data', 'cap-bases.json')
    )

    const result = await deleteCodexRolloutsPermanently(
      [...todayTargets, ...oldTargets].map((filePath) => ({ agent: 'codex', filePath })),
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      references,
      async () => true,
      (reason) => keptReasons.push(reason)
    )
    await references.save()

    expect(result.deleted).toBe(66)
    expect(todayTargets.filter(exists)).toHaveLength(2)
    expect(oldTargets.filter(exists)).toEqual([])
    expect(keptReasons).toEqual(['relistCap', 'relistCap'])
    expect(infoLogs.some((line) => line.includes('recent-folder unlink cap reached'))).toBe(true)
  }, 30_000)

  // Creating symlinks on Windows needs Developer Mode or admin rights.
  it.skipIf(process.platform === 'win32')(
    'follows a symlinked fork compressed and moved into an already-walked dated folder',
    async () => {
      root = mkdtempSync(join(tmpdir(), 'orca-codex-refs-'))
      vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
      const home = join(root, 'codex')
      mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
      const oldFolder = join(home, ...DATED)
      const archived = join(home, 'archived_sessions')
      mkdirSync(archived, { recursive: true })

      const parentId = '00000001-0000-4000-8000-000000000000'
      const forkId = '00000002-0000-4000-8000-000000000000'
      const parent = write(
        join(oldFolder, NUMBERED_NAME('2026-11-01', 1)),
        rollout(parentId, '/gone')
      )
      const forkName = NUMBERED_NAME('2026-11-01', 2)
      const rawTarget = write(join(root, 'bridge', forkName), rollout(forkId, '/live', parentId))
      const packedTarget = write(
        join(root, 'bridge', `${forkName}.zst`),
        zstdCompressSync(rollout(forkId, '/live', parentId))
      )
      const archivedLink = join(archived, forkName)
      symlinkSync(rawTarget, archivedLink)

      let moved = false
      onReaddir = (folder) => {
        if (!moved && folder.endsWith('archived_sessions') && exists(archivedLink)) {
          moved = true
          rmSync(archivedLink)
          symlinkSync(packedTarget, join(oldFolder, `${forkName}.zst`))
        }
      }

      const result = await deleteCodexRolloutsPermanently(
        [{ agent: 'codex', filePath: parent }],
        async () => true,
        async () => ({ homes: [home], protectedRoots: [] })
      )

      expect(moved).toBe(true)
      expect(result.deleted).toBe(0)
      expect(exists(parent)).toBe(true)
    }
  )

  it('catches a pending unfinished fork that writes its header within 5 s of prepare', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-refs-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    const oldFolder = join(home, ...DATED)

    const parentId = '00000001-0000-4000-8000-000000000000'
    const forkId = '00000002-0000-4000-8000-000000000000'
    const parent = write(
      join(oldFolder, NUMBERED_NAME('2026-11-01', 1)),
      rollout(parentId, '/gone')
    )
    const forkPath = join(oldFolder, NUMBERED_NAME('2026-11-01', 2))
    writeFileSync(forkPath, '')
    // ast-grep-ignore: test-no-wall-clock -- places empty file past the 5 s window (<10 min)
    const sixSecondsAgo = new Date(Date.now() - 6_000)
    utimesSync(forkPath, sixSecondsAgo, sixSecondsAgo)

    const references = createCodexRolloutHistoryReferences(join(root, 'user-data', 'pending.json'))
    expect(await references.prepare([home])).toBe(true)

    // Fork finishes writing its header into the existing file immediately after prepare().
    writeFileSync(forkPath, rollout(forkId, '/live', parentId))
    const result = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: parent }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      references
    )
    await references.save()

    expect(result.deleted).toBe(0)
    expect(exists(parent)).toBe(true)
  })

  // Windows chmod does not restrict file reads for the current owner.
  it.skipIf(process.platform === 'win32')(
    'keeps EACCES rollouts younger than 10 min blocking instead of skipping them past 5 s',
    async () => {
      root = mkdtempSync(join(tmpdir(), 'orca-codex-refs-'))
      const home = join(root, 'codex')
      const oldFolder = join(home, ...DATED)
      const lockedFork = write(
        join(oldFolder, NUMBERED_NAME('2026-11-01', 2)),
        rollout('00000002-0000-4000-8000-000000000000', '/live')
      )
      // ast-grep-ignore: test-no-wall-clock -- places unreadable file past 5 s but under 10 min
      const sixSecondsAgo = new Date(Date.now() - 6_000)
      utimesSync(lockedFork, sixSecondsAgo, sixSecondsAgo)
      chmodSync(lockedFork, 0o000)
      restoreModes.push(lockedFork)

      const references = createCodexRolloutHistoryReferences(join(root, 'eacces.json'))
      expect(await references.prepare([home])).toBe(false)
    }
  )

  it('defers deletion when more than 16 unfinished rollouts are pending', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-refs-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    const oldFolder = join(home, ...DATED)

    const parentId = '00000001-0000-4000-8000-000000000000'
    const parent = write(
      join(oldFolder, NUMBERED_NAME('2026-11-01', 1)),
      rollout(parentId, '/gone')
    )
    // ast-grep-ignore: test-no-wall-clock -- places 17 empty rollouts past 5 s (<10 min)
    const sixSecondsAgo = new Date(Date.now() - 6_000)
    const pendingPaths: string[] = []
    for (let index = 2; index <= 18; index += 1) {
      const filePath = join(oldFolder, NUMBERED_NAME('2026-11-01', index))
      writeFileSync(filePath, '')
      utimesSync(filePath, sixSecondsAgo, sixSecondsAgo)
      pendingPaths.push(filePath)
    }

    const references = createCodexRolloutHistoryReferences(join(root, 'over-cap.json'))
    expect(await references.prepare([home])).toBe(false)

    // One of the 17 unfinished rollouts completes its header within the 5 s retry window.
    writeFileSync(
      pendingPaths[0],
      rollout('00000002-0000-4000-8000-000000000000', '/live', parentId)
    )
    expect(await references.refresh([home])).toBe('incomplete')
    const result = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: parent }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      references
    )

    expect(result.deleted).toBe(0)
    expect(exists(parent)).toBe(true)
  })

  it('guards WSL link boundaries in checkPendingRolloutStat before statting', async () => {
    vi.spyOn(pathProbes, 'pathCrossesIntoWsl').mockResolvedValueOnce(true)
    const state = await checkPendingRolloutStat('/nonexistent/retargeted-link.jsonl', {
      path: '/nonexistent/retargeted-link.jsonl',
      size: 0,
      mtimeMs: 0
    })
    expect(state).toBe('wsl')
  })

  it('skips reopening unchanged pending rollouts during folder relists', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-refs-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

    // ast-grep-ignore: test-no-wall-clock -- matches real filesystem mtime and recentDates()
    const now = new Date()
    const todayParts = [
      String(now.getFullYear()),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0')
    ]
    const todayDate = todayParts.join('-')
    const todayFolder = join(home, 'sessions', ...todayParts)
    mkdirSync(todayFolder, { recursive: true })

    const targets = Array.from({ length: 4 }, (_, index) => {
      const id = `${String(index + 1).padStart(8, '0')}-0000-4000-8000-000000000000`
      return write(join(todayFolder, NUMBERED_NAME(todayDate, index + 1)), rollout(id, '/gone'))
    })
    const sixSecondsAgo = new Date(now.getTime() - 6_000)
    const pendingNames = new Set<string>()
    for (let index = 10; index < 15; index += 1) {
      const name = NUMBERED_NAME(todayDate, index)
      const pendingPath = join(todayFolder, name)
      writeFileSync(pendingPath, '')
      utimesSync(pendingPath, sixSecondsAgo, sixSecondsAgo)
      pendingNames.add(name)
    }
    utimesSync(todayFolder, WRITTEN, WRITTEN)

    const references = createCodexRolloutHistoryReferences(join(root, 'relist-pending.json'))
    expect(await references.prepare([home])).toBe(true)

    let reopenedDuringRelists = 0
    onOpen = (path) => {
      if (pendingNames.has(basename(path))) {
        reopenedDuringRelists += 1
      }
    }
    const result = await deleteCodexRolloutsPermanently(
      targets.map((filePath) => ({ agent: 'codex', filePath })),
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      references
    )

    expect(result.deleted).toBe(4)
    expect(reopenedDuringRelists).toBe(0)
  })

  it('probes moved fork when it vanishes between readdir and lstat in relistNames', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-refs-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    const oldFolder = join(home, ...DATED)
    const archived = join(home, 'archived_sessions')
    mkdirSync(archived, { recursive: true })
    utimesSync(archived, WRITTEN, WRITTEN)

    const parentId = '00000001-0000-4000-8000-000000000000'
    const forkId = '00000002-0000-4000-8000-000000000000'
    const parent = write(
      join(oldFolder, NUMBERED_NAME('2026-11-01', 1)),
      rollout(parentId, '/gone')
    )
    const references = createCodexRolloutHistoryReferences(join(root, 'relist-vanish.json'))
    expect(await references.prepare([home])).toBe(true)

    // Restore a previously unseen fork into archived_sessions, then unarchive it to oldFolder
    // right after relistNames's readdir returns its name (before lstatUnlessAbsent).
    const forkName = NUMBERED_NAME('2026-11-01', 2)
    const archivedFork = write(join(archived, forkName), rollout(forkId, '/live', parentId))
    const unarchivedFork = join(oldFolder, forkName)
    const bumped = new Date(WRITTEN.getTime() + 60_000)
    utimesSync(archived, bumped, bumped)

    let moved = false
    onReaddir = (folder) => {
      if (!moved && folder.endsWith('archived_sessions') && exists(archivedFork)) {
        moved = true
        renameSync(archivedFork, unarchivedFork)
      }
    }

    await references.refresh([home])
    // Second sweep attempt sees empty archived_sessions and must still keep parent.
    const result = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: parent }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      references
    )

    expect(moved).toBe(true)
    expect(result.deleted).toBe(0)
    expect(exists(parent)).toBe(true)
  })

  it('skips readNames enumeration once external relist cap is exhausted', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-refs-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    const archived = join(home, 'archived_sessions')
    mkdirSync(archived, { recursive: true })
    utimesSync(archived, WRITTEN, WRITTEN)

    const targets = Array.from({ length: 28 }, (_, index) => {
      const id = `${String(index + 1).padStart(8, '0')}-0000-4000-8000-000000000000`
      return write(
        join(home, ...DATED, NUMBERED_NAME('2026-11-01', index + 1)),
        rollout(id, '/gone')
      )
    })
    // After target #26 bumps archived_sessions while left === 0, targets #27 and #28 must be
    // rejected by refreshBlocked(homes) before readNames() enumerates their names.
    const tailNames = new Set(targets.slice(26).map((path) => basename(path)))

    let bump = 0
    let tailLstats = 0
    onLstat = (path) => {
      if (bump >= 26 && tailNames.has(basename(path))) {
        tailLstats += 1
      }
    }

    const references = createCodexRolloutHistoryReferences(join(root, 'skip-readnames.json'))
    const result = await deleteCodexRolloutsPermanently(
      targets.map((filePath) => ({ agent: 'codex', filePath })),
      async () => {
        bump += 1
        const stamp = new Date(WRITTEN.getTime() + bump * 60_000)
        utimesSync(archived, stamp, stamp)
        return true
      },
      async () => ({ homes: [home], protectedRoots: [] }),
      references
    )

    expect(result.deleted).toBe(25)
    expect(tailLstats).toBe(0)
  })
})
