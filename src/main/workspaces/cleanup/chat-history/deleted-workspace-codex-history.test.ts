import { spawn, type ChildProcess } from 'node:child_process'
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  createCodexRolloutDeleteKeptCounts,
  deleteCodexRolloutsPermanently,
  deleteWorkspaceCodexRollouts
} from '../../../codex/history/cleanup/codex-rollout-permanent-delete'
import { createCodexRolloutHistoryReferences } from '../../../codex/history/cleanup/codex-rollout-history-references'
import { createCodexWriterLockSession } from '../../../codex/history/cleanup/codex-rollout-writer-lock'
import {
  sweepDeletedWorkspaceChatHistory,
  type ChatHistorySweepKeptCounts
} from './deleted-workspace-chat-history'

// Fixed and long past: the sweep's idle check reads the clock, and these files are older than any run.
const WRITTEN = new Date('2026-01-01T12:00:00.000Z')
const RECENT = new Date('2026-01-02T11:59:50.000Z')
const NOW = Date.parse('2026-01-02T12:00:00.000Z')
const uuid = (n: number): string => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
const NAME = (id: string): string =>
  `rollout-2026-11-01T10-00-00-0000000${id}-0000-4000-8000-000000000000.jsonl`
const NAMED = (n: number, date = '2026-11-01'): string =>
  `rollout-${date}T10-00-00-${uuid(n)}.jsonl`
const DATED = ['sessions', '2026', '11', '01']

let root: string | undefined
const children: ChildProcess[] = []

afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill()
  }
  vi.unstubAllEnvs()
  if (root) {
    rmSync(root, { recursive: true, force: true })
    root = undefined
  }
})

/** A Codex rollout: the start folder, one turn per later cwd, then a long reply with no cwd. */
function rollout(
  startCwd: string,
  turnCwds: string[] = [],
  options: { historyMode?: 'legacy' | 'paginated'; large?: boolean } = {}
): string {
  const records = [
    {
      type: 'session_meta',
      payload: {
        session_id: 's',
        id: 'thread',
        timestamp: WRITTEN.toISOString(),
        cwd: startCwd,
        originator: 'codex_cli_rs',
        cli_version: '0.172.0',
        ...(options.historyMode ? { history_mode: options.historyMode } : {})
      }
    },
    ...turnCwds.map((cwd) => ({ type: 'turn_context', payload: { cwd } })),
    ...(options.large !== false
      ? [
          {
            type: 'event_msg',
            payload: { type: 'exec', cwd: startCwd, text: 'x'.repeat(300 * 1024) }
          }
        ]
      : [])
  ]
  return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`
}

function forkRollout(
  cwd: string,
  parentId: string,
  options: { attached?: boolean; forkedFromId?: string } = {}
): string {
  return `${JSON.stringify({
    type: 'session_meta',
    payload: {
      session_id: 'f',
      id: 'fork',
      timestamp: WRITTEN.toISOString(),
      cwd,
      originator: 'codex_cli_rs',
      cli_version: '0.172.0',
      history_mode: 'paginated',
      history_base: { thread_id: parentId, end_ordinal_exclusive: 1, end_byte_offset: 10 },
      ...(options.attached
        ? { attached_thread: true, forked_from_id: options.forkedFromId ?? parentId }
        : {})
    }
  })}\n`
}

function write(path: string, contents: string | Buffer, mtime: Date = WRITTEN): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
  utimesSync(path, mtime, mtime)
  return path
}

async function holdRealFlock(lockFilePath: string): Promise<() => Promise<void>> {
  mkdirSync(dirname(lockFilePath), { recursive: true })
  const child = spawn(
    'perl',
    [
      '-e',
      'use Fcntl qw(:flock); $|=1; open(my $f, "+>>", $ARGV[0]) or die $!; flock($f, LOCK_EX | LOCK_NB) or die $!; print "locked\\n"; <STDIN>;',
      lockFilePath
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  )
  children.push(child)
  await new Promise<void>((resolve, reject) => {
    let out = ''
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8')
      if (out.includes('locked')) {
        resolve()
      }
    })
    child.once('error', reject)
    child.once('exit', (code) => {
      if (!out.includes('locked')) {
        reject(new Error(`lock holder exited (${code})`))
      }
    })
  })
  return async () => {
    child.stdin.end()
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) {
        resolve()
      } else {
        child.once('exit', () => resolve())
      }
    })
  }
}

function makeStore(base: string): RuntimeStore {
  mkdirSync(join(base, 'repos', 'app'), { recursive: true })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these store methods
  return {
    getSettings: () => ({
      workspaceDir: join(base, 'workspaces'),
      nestWorkspaces: true,
      workspaceDirHistory: []
    }),
    getRepos: () => [
      {
        id: 'app',
        path: join(base, 'repos', 'app'),
        displayName: 'app',
        badgeColor: '',
        addedAt: 0
      }
    ],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => []
  } as unknown as RuntimeStore
}

describe('sweepDeletedWorkspaceChatHistory with Codex rollouts', () => {
  // Creating symlinks on Windows needs Developer Mode or admin rights.
  it.skipIf(process.platform === 'win32')(
    'deletes every name across Codex homes, sweeps stale locks, keeps actively locked or resumed copies, and handles lockless homes',
    async () => {
      root = mkdtempSync(join(tmpdir(), 'orca-codex-history-'))
      vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
      const appWorkspaces = join(root, 'workspaces', 'app')
      mkdirSync(join(appWorkspaces, 'live'), { recursive: true })
      const gone = join(appWorkspaces, 'gone')
      const live = join(appWorkspaces, 'live')
      const system = join(root, 'codex')
      const managed = join(root, 'user-data', 'codex-runtime-home', 'home')
      const account = join(root, 'user-data', 'codex-accounts', 'a1', 'home')
      const homes = [system, managed, account]

      const shared = write(join(system, ...DATED, NAME('1')), rollout(gone, [gone]))
      mkdirSync(join(managed, ...DATED), { recursive: true })
      linkSync(shared, join(managed, ...DATED, NAME('1')))
      const sharedPacked = write(
        join(account, ...DATED, `${NAME('1')}.zst`),
        zstdCompressSync(rollout(gone, [gone]))
      )
      const sharedArchived = write(join(account, 'archived_sessions', NAME('1')), rollout(gone))
      symlinkSync(join(root, 'missing'), join(managed, ...DATED, `${NAME('1')}.zst`))
      const marker = write(
        join(managed, '.orca-session-copies', '2026', '11', '01', `${NAME('1')}.json`),
        '{}'
      )
      const aside = write(
        join(managed, ...DATED, `${NAME('1')}.orca-legacy-copy.2`),
        rollout(gone, [gone])
      )
      const asideProbe = write(join(managed, ...DATED, `${NAME('1')}.orca-legacy-copy.probe`), '')
      const unusedReservation = write(
        join(managed, ...DATED, `${NAME('1')}.orca-legacy-copy.3`),
        ''
      )

      const resumed = write(join(system, ...DATED, NAME('2')), rollout(gone, [gone]))
      const resumedPacked = write(
        join(account, ...DATED, `${NAME('2')}.zst`),
        zstdCompressSync(rollout(gone, [gone, live]))
      )

      const packedOnly = write(
        join(system, ...DATED, `${NAME('3')}.zst`),
        zstdCompressSync(rollout(gone))
      )
      mkdirSync(join(root, 'backup'))
      linkSync(packedOnly, join(root, 'backup', 'rollout.zst'))
      const packedLink = join(account, ...DATED, `${NAME('3')}.zst`)
      symlinkSync(packedOnly, packedLink)

      const reverted = write(
        join(
          system,
          ...DATED,
          NAME('6').replace('.jsonl', '_00000006-0000-4000-8000-000000000001.jsonl')
        ),
        rollout(gone, [gone])
      )

      // Stale unheld lock on #5 is swept; real flock-held lock on #4 keeps #4.
      const staleLocked = write(join(system, ...DATED, NAME('5')), rollout(gone, [gone]))
      write(join(account, 'thread-writer-locks', '00000005-0000-4000-8000-000000000000.lock'), '')
      const open = write(join(system, ...DATED, NAME('4')), rollout(gone, [gone]))
      const releaseLock = await holdRealFlock(
        join(account, 'thread-writer-locks', '00000004-0000-4000-8000-000000000000.lock')
      )

      try {
        const freed =
          statSync(shared).size +
          statSync(sharedPacked).size +
          statSync(sharedArchived).size +
          statSync(aside).size +
          statSync(reverted).size +
          statSync(staleLocked).size
        const store = makeStore(root)
        const listed = [shared, resumed, packedOnly, reverted, staleLocked, open].map(
          (filePath) =>
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture
            ({
              executionHostId: 'local',
              agent: 'codex',
              sessionId: filePath,
              cwd: gone,
              filePath,
              modifiedAt: WRITTEN.toISOString()
            }) as AiVaultSession
        )

        const result = await sweepDeletedWorkspaceChatHistory({
          store,
          now: NOW,
          listSessions: async () => listed,
          isEnabled: () => true,
          deleteSessions: (targets, shouldDelete) =>
            deleteCodexRolloutsPermanently(targets, shouldDelete, async () => ({
              homes,
              protectedRoots: []
            }))
        })

        expect(
          [
            shared,
            join(managed, ...DATED, NAME('1')),
            sharedPacked,
            sharedArchived,
            join(managed, ...DATED, `${NAME('1')}.zst`),
            marker,
            aside,
            asideProbe,
            unusedReservation,
            packedOnly,
            packedLink,
            reverted,
            staleLocked
          ].filter(exists)
        ).toEqual([])
        expect([resumed, resumedPacked, open].filter(exists)).toEqual([
          resumed,
          resumedPacked,
          open
        ])
        expect(result.transcripts).toEqual({ deleted: 4, failed: 0, freedBytes: freed })
      } finally {
        await releaseLock()
      }

      // A home without `thread-writer-locks/` still deletes idle (>1 h) rollouts.
      rmSync(join(account, 'thread-writer-locks'), { recursive: true, force: true })
      const lockless = write(join(system, ...DATED, NAME('7')), rollout(gone, [gone]))
      const store = makeStore(root)
      const locklessRun = await sweepDeletedWorkspaceChatHistory({
        store,
        now: NOW,
        listSessions: async () => [
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture
          {
            executionHostId: 'local',
            agent: 'codex',
            sessionId: lockless,
            cwd: gone,
            filePath: lockless,
            modifiedAt: WRITTEN.toISOString()
          } as AiVaultSession
        ],
        isEnabled: () => true,
        deleteSessions: (targets, shouldDelete) =>
          deleteCodexRolloutsPermanently(targets, shouldDelete, async () => ({
            homes,
            protectedRoots: []
          }))
      })
      expect(exists(lockless)).toBe(false)
      expect(locklessRun.transcripts.deleted).toBe(1)
    }
  )
})

describe('Brennan shape: thousands of old rollouts + fresh, vanishing, stale-locked, and held-locked', () => {
  it.skipIf(process.platform === 'win32')(
    'deletes all 2,499 eligible old rollouts in one pass and reports exact per-rule kept counts',
    async () => {
      root = mkdtempSync(join(tmpdir(), 'orca-codex-brennan-'))
      vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
      const appWorkspaces = join(root, 'workspaces', 'app')
      const liveFolder = join(appWorkspaces, 'live-workspace')
      mkdirSync(liveFolder, { recursive: true })
      const home = join(root, 'codex')
      mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
      const store = makeStore(root)

      const sessions: AiVaultSession[] = []
      const eligiblePaths: string[] = []
      const goneCount = 100
      const totalOld = 2500
      const smallRolloutCache = new Map<string, string>()

      for (let i = 1; i <= totalOld; i++) {
        const gone = join(appWorkspaces, `gone-${(i % goneCount) + 1}`)
        let content = smallRolloutCache.get(gone)
        if (!content) {
          content = rollout(gone, [gone], { historyMode: 'paginated', large: false })
          smallRolloutCache.set(gone, content)
        }
        const day = String((i % 28) + 1).padStart(2, '0')
        const date = `2026-10-${day}`
        const fileName = NAMED(i, date)
        let filePath: string
        if (i % 50 === 0) {
          filePath = write(join(home, 'archived_sessions', fileName), content)
        } else if (i % 25 === 0) {
          filePath = write(
            join(home, 'sessions', '2026', '10', day, `${fileName}.zst`),
            zstdCompressSync(content)
          )
        } else {
          filePath = write(join(home, 'sessions', '2026', '10', day, fileName), content)
        }
        sessions.push(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture
          {
            executionHostId: 'local',
            agent: 'codex',
            sessionId: filePath,
            cwd: gone,
            filePath,
            modifiedAt: WRITTEN.toISOString()
          } as AiVaultSession
        )
        if (i !== 2) {
          eligiblePaths.push(filePath)
        }
      }

      // #1 has a stale unheld lock (must be swept & deleted); #2 has an active real flock (must stay).
      writeFileSync(join(home, 'thread-writer-locks', `${uuid(1)}.lock`), '')
      const heldPath = sessions[1].filePath
      const releaseHeld = await holdRealFlock(join(home, 'thread-writer-locks', `${uuid(2)}.lock`))

      // Fresh empty rollout (<10 s old relative to NOW) in live folder + a vanishing rollout deleted mid-scan.
      const freshPath = write(
        join(home, 'sessions', '2026', '12', '01', NAMED(90001, '2026-12-01')),
        '',
        RECENT
      )
      sessions.push(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture
        {
          executionHostId: 'local',
          agent: 'codex',
          sessionId: freshPath,
          cwd: liveFolder,
          filePath: freshPath,
          modifiedAt: RECENT.toISOString()
        } as AiVaultSession
      )
      const vanishingPath = write(
        join(home, 'sessions', '2026', '12', '01', NAMED(90002, '2026-12-01')),
        ''
      )
      const vanishingDirReal = realpathSync(dirname(vanishingPath))

      let vanishedDuringScan = false
      const references = createCodexRolloutHistoryReferences(
        join(root, 'user-data', 'codex-rollout-history-bases.json'),
        undefined,
        {
          onDirectoryListed: (dir) => {
            if (!vanishedDuringScan && dir === vanishingDirReal) {
              vanishedDuringScan = true
              unlinkSync(vanishingPath)
            }
          }
        }
      )
      const writerLocks = createCodexWriterLockSession()
      const codexKept = createCodexRolloutDeleteKeptCounts()
      let capturedSummary:
        | {
            listed: number
            deleted: number
            failed: number
            freedBytes: number
            kept: ChatHistorySweepKeptCounts
          }
        | undefined

      try {
        const result = await sweepDeletedWorkspaceChatHistory({
          store,
          now: NOW,
          codexKept,
          onSummary: (summary) => {
            capturedSummary = summary
          },
          listSessions: async () => sessions,
          isEnabled: () => true,
          deleteSessions: (targets, shouldDelete, stillGone) =>
            deleteCodexRolloutsPermanently(
              targets,
              shouldDelete,
              async () => ({ homes: [home], protectedRoots: [] }),
              references,
              stillGone,
              { referenceScope: 'backfill', writerLocks, kept: codexKept }
            )
        })

        expect(vanishedDuringScan).toBe(true)
        expect(result.transcripts.deleted).toBe(2499)
        expect(result.transcripts.failed).toBe(0)
        expect(result.transcripts.freedBytes).toBeGreaterThan(0)
        expect(exists(heldPath)).toBe(true)
        expect(exists(freshPath)).toBe(true)
        expect(eligiblePaths.filter(exists)).toEqual([])
        expect(capturedSummary?.listed).toBe(2501)
        expect(capturedSummary?.deleted).toBe(2499)
        expect(capturedSummary?.kept.openInCodex).toBe(1)
        expect(capturedSummary?.kept.idleGrace).toBe(1)
      } finally {
        await releaseHeld()
      }
    },
    // Creates and deletes 2,500 real temp files on disk to reproduce production-scale sweeps.
    30_000
  )
})

describe('fork parents (backfill and per-workspace callers)', () => {
  it('backfill keeps live-referenced parents and attached children, deletes gone chains in one pass', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-forks-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

    // Live active fork (with unparseable first line and no trailing newline) referencing gone parent #7.
    const keptParent = write(
      join(home, ...DATED, NAME('7')),
      rollout('/gone', [], { large: false })
    )
    const liveFork = write(
      join(home, ...DATED, NAME('8')),
      `{"type":"session_meta","payload":null}\n${forkRollout('/live', '00000007-0000-4000-8000-000000000000').trimEnd()}`
    )
    // Live archived fork referencing gone parent #b.
    const archivedForkParent = write(
      join(home, ...DATED, NAME('b')),
      rollout('/gone', [], { large: false })
    )
    const archivedLiveFork = write(
      join(home, 'archived_sessions', NAME('c')),
      forkRollout('/live', '0000000b-0000-4000-8000-000000000000')
    )
    // Attached child in live workspace referencing gone parent #d.
    const attachedParent = write(
      join(home, ...DATED, NAME('d')),
      rollout('/gone', [], { large: false })
    )
    const attachedChild = write(
      join(home, ...DATED, NAME('e')),
      forkRollout('/live', '0000000d-0000-4000-8000-000000000000', { attached: true })
    )
    // 3-link chain A <- B <- C all in gone folder, listed parent-first.
    const chainA = write(join(home, ...DATED, NAMED(101)), rollout('/gone', [], { large: false }))
    const chainB = write(join(home, ...DATED, NAMED(102)), forkRollout('/gone', uuid(101)))
    const chainC = write(join(home, ...DATED, NAMED(103)), forkRollout('/gone', uuid(102)))

    const kept = createCodexRolloutDeleteKeptCounts()
    const result = await deleteCodexRolloutsPermanently(
      [keptParent, archivedForkParent, attachedParent, chainA, chainB, chainC].map((filePath) => ({
        agent: 'codex',
        filePath
      })),
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      undefined,
      async () => true,
      { referenceScope: 'backfill', kept }
    )

    expect(
      [
        keptParent,
        liveFork,
        archivedForkParent,
        archivedLiveFork,
        attachedParent,
        attachedChild,
        chainA,
        chainB,
        chainC
      ].filter(exists)
    ).toEqual([
      keptParent,
      liveFork,
      archivedForkParent,
      archivedLiveFork,
      attachedParent,
      attachedChild
    ])
    expect(result.deleted).toBe(3)
    expect(result.failed).toBe(0)
    expect(kept.forkReferenced).toBe(2)
    expect(kept.attachedChild).toBe(1)
  })

  it('rescans stale v2 caches so attached children still protect their parents on upgrade', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-v2-cache-'))
    const userData = join(root, 'user-data')
    vi.stubEnv('ORCA_USER_DATA_PATH', userData)
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    mkdirSync(userData, { recursive: true })

    const parent = write(
      join(home, ...DATED, NAMED(701)),
      rollout('/gone', [], { historyMode: 'paginated', large: false })
    )
    // Attached child with no history_base — only attached_thread + forked_from_id protects parent.
    write(
      join(home, ...DATED, NAMED(702)),
      `${JSON.stringify({
        type: 'session_meta',
        payload: {
          session_id: 'a',
          id: uuid(702),
          timestamp: WRITTEN.toISOString(),
          cwd: '/live',
          originator: 'codex_cli_rs',
          cli_version: '0.172.0',
          history_mode: 'paginated',
          attached_thread: true,
          forked_from_id: uuid(701)
        }
      })}\n`
    )
    // Pre-seed legacy v2 cache lacking attachedTo.
    writeFileSync(
      join(userData, 'codex-rollout-history-bases.json'),
      JSON.stringify({ version: 2, bases: [[uuid(702), null]] })
    )

    const kept = createCodexRolloutDeleteKeptCounts()
    const result = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: parent }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      undefined,
      async () => true,
      { referenceScope: 'backfill', kept }
    )

    expect(result.deleted).toBe(0)
    expect(exists(parent)).toBe(true)
    expect(kept.attachedChild).toBe(1)
  })

  it('per-workspace delete protects kept same-workspace children, deletes local chains, and skips global walks for legacy rollouts', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-ws-delete-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

    // Local chain where child is kept (e.g. resumed elsewhere) -> parent must stay.
    const keptLocalParent = write(
      join(home, ...DATED, NAMED(201)),
      rollout('/gone', [], { historyMode: 'paginated', large: false })
    )
    const keptLocalChild = write(join(home, ...DATED, NAMED(202)), forkRollout('/gone', uuid(201)))
    // Local chain where all rollouts are eligible -> both delete children-first.
    const eligibleParent = write(
      join(home, ...DATED, NAMED(203)),
      rollout('/gone', [], { historyMode: 'paginated', large: false })
    )
    const eligibleChild = write(join(home, ...DATED, NAMED(204)), forkRollout('/gone', uuid(203)))
    // Legacy rollout -> deletes directly without scanning.
    const legacyRollout = write(
      join(home, ...DATED, NAMED(205)),
      rollout('/gone', [], { historyMode: 'legacy', large: false })
    )

    const kept = createCodexRolloutDeleteKeptCounts()
    const result = await deleteWorkspaceCodexRollouts(
      [keptLocalParent, keptLocalChild, eligibleParent, eligibleChild, legacyRollout].map(
        (filePath) => ({ agent: 'codex', filePath })
      ),
      async ({ filePath }) => filePath !== keptLocalChild,
      async () => ({ homes: [home], protectedRoots: [] }),
      async () => true,
      { kept }
    )

    expect(
      [keptLocalParent, keptLocalChild, eligibleParent, eligibleChild, legacyRollout].filter(exists)
    ).toEqual([keptLocalParent, keptLocalChild])
    expect(result.deleted).toBe(3)
    expect(kept.forkReferenced).toBe(1)
    expect(kept.ineligible).toBe(1)
  })
})

describe('archive and compression races', () => {
  it('catches a live fork archived from sessions/ to archived_sessions/ after sessions/ starts scanning', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-archive-race-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    mkdirSync(join(home, 'archived_sessions'), { recursive: true })

    // Parent sits in 2026/11/01; fork sits in 2026/11/02 (already archived into archived_sessions before scan reads archived_sessions).
    const parent = write(
      join(home, ...DATED, NAMED(301)),
      rollout('/gone', [], { historyMode: 'paginated', large: false })
    )
    const activeFork = write(
      join(home, 'sessions', '2026', '11', '02', NAMED(302, '2026-11-02')),
      forkRollout('/live', uuid(301))
    )
    const activeForkDirReal = realpathSync(dirname(activeFork))
    const archivedFork = join(home, 'archived_sessions', NAMED(302, '2026-11-02'))
    let movedMidScan = false
    const references = createCodexRolloutHistoryReferences(
      join(root, 'user-data', 'codex-rollout-history-bases.json'),
      undefined,
      {
        onDirectoryListed: (dir) => {
          // Move the fork from sessions/ to archived_sessions/ right after readdir lists its dated dir.
          if (!movedMidScan && dir === activeForkDirReal) {
            movedMidScan = true
            renameSync(activeFork, archivedFork)
          }
        }
      }
    )

    const result = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: parent }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      references
    )

    expect(movedMidScan).toBe(true)
    expect(exists(parent)).toBe(true)
    expect(exists(archivedFork)).toBe(true)
    expect(result.deleted).toBe(0)
  })

  it('removes all representations when a target is archived or compressed between discovery and unlink', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-compress-race-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    mkdirSync(join(home, 'archived_sessions'), { recursive: true })

    const content = rollout('/gone', [], { historyMode: 'legacy', large: false })
    const plain = write(join(home, ...DATED, NAMED(310)), content)
    const archived = join(home, 'archived_sessions', `${NAMED(310)}.zst`)

    // Move + compress the target after discovery (before deleteCodexRolloutsPermanently reads names).
    unlinkSync(plain)
    write(archived, zstdCompressSync(content))

    const result = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: plain }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] })
    )

    expect(exists(plain)).toBe(false)
    expect(exists(archived)).toBe(false)
    expect(result.deleted).toBe(1)
    expect(result.failed).toBe(0)
  })
})

describe('more than 16 unfinished rollouts', () => {
  it('deletes all 50 old rollouts alongside 25 empty/partial rollouts without caching unsettled ones', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-unfinished-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

    const oldTargets: string[] = []
    for (let i = 1; i <= 50; i++) {
      oldTargets.push(
        write(
          join(home, ...DATED, NAMED(400 + i)),
          rollout('/gone', [], { historyMode: 'paginated', large: false })
        )
      )
    }
    const unfinishedPaths: string[] = []
    for (let i = 1; i <= 25; i++) {
      // Mix of 0-byte empty rollouts and half-written unterminated JSON lines.
      const body = i % 2 === 0 ? '' : '{"type":"session_meta","payload":{"id":"part'
      unfinishedPaths.push(
        write(
          join(home, 'sessions', '2026', '12', '01', NAMED(500 + i, '2026-12-01')),
          body,
          RECENT
        )
      )
    }
    const futureParent = write(
      join(home, ...DATED, NAMED(600)),
      rollout('/gone', [], { historyMode: 'paginated', large: false })
    )

    const first = await deleteCodexRolloutsPermanently(
      oldTargets.map((filePath) => ({ agent: 'codex', filePath })),
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] })
    )

    expect(first.deleted).toBe(50)
    expect(first.failed).toBe(0)
    expect(oldTargets.filter(exists)).toEqual([])
    expect(unfinishedPaths.filter(exists)).toHaveLength(25)

    // Once one unfinished rollout finishes writing its fork header, the next backfill protects its parent.
    write(unfinishedPaths[0], forkRollout('/live', uuid(600)))
    const second = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: futureParent }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] })
    )

    expect(second.deleted).toBe(0)
    expect(exists(futureParent)).toBe(true)
  })
})

function exists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}
