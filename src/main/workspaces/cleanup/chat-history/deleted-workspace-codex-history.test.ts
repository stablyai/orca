import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import type * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { zstdCompressSync } from 'node:zlib'
import { spawnProcess } from '@orca/process-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { deleteCodexRolloutsPermanently } from '../../../codex/history/cleanup/codex-rollout-permanent-delete'
import { sweepDeletedWorkspaceChatHistory } from './deleted-workspace-chat-history'

let onReaddir: ((folder: string) => void) | null = null

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof fsPromises>()
  return {
    ...real,
    readdir: vi.fn(async (...args: Parameters<typeof real.readdir>) => {
      const entries = await real.readdir(...args)
      onReaddir?.(String(args[0]))
      return entries
    })
  }
})

// Holds a thread lock the way Codex does: flock on macOS and Linux, LockFileEx on Windows.
async function holdThreadLock(lock: string): Promise<() => Promise<void>> {
  const windows = process.platform === 'win32'
  const perl = existsSync('/usr/bin/perl') ? '/usr/bin/perl' : 'perl'
  const holder = spawnProcess({
    program: windows ? 'powershell.exe' : perl,
    args: windows
      ? [
          '-NoProfile',
          '-Command',
          "$l = [IO.File]::Open($env:LOCK, 'OpenOrCreate', 'ReadWrite', 'ReadWrite, Delete'); $l.Lock(0, 1); [Console]::Out.WriteLine('locked'); [void][Console]::In.ReadLine()"
        ]
      : [
          '-MFcntl=:flock',
          '-e',
          'open(my $l, "+>>", $ARGV[0]) or die; flock($l, LOCK_EX) or die; $| = 1; print "locked\\n"; <STDIN>',
          lock
        ],
    env: { ...process.env, LOCK: lock },
    stdio: 'pipe'
  })
  const closed = new Promise((resolve) => holder.once('close', resolve))
  await createInterface({ input: holder.stdout })[Symbol.asyncIterator]().next()
  return async () => {
    holder.stdin.end()
    await closed
  }
}

// Fixed and long past: the sweep's own idle check reads the clock, and these files are older than any run.
const WRITTEN = new Date('2026-01-01T12:00:00.000Z')
const NOW = Date.parse('2026-01-02T12:00:00.000Z')
const NAME = (id: string): string =>
  `rollout-2026-11-01T10-00-00-0000000${id}-0000-4000-8000-000000000000.jsonl`
const NUMBERED_NAME = (date: string, index: number): string =>
  `rollout-${date}T10-00-00-${String(index).padStart(8, '0')}-0000-4000-8000-000000000000.jsonl`
const DATED = ['sessions', '2026', '11', '01']

let root: string

afterEach(() => {
  onReaddir = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
})

/** A Codex rollout: the start folder, one turn per later cwd, then a long reply with no cwd. */
function rollout(startCwd: string, turnCwds: string[] = []): string {
  const records = [
    { type: 'session_meta', payload: { id: 'thread', cwd: startCwd } },
    ...turnCwds.map((cwd) => ({ type: 'turn_context', payload: { cwd } })),
    // Tool calls name other folders; only session_meta and turn_context records count.
    { type: 'event_msg', payload: { type: 'exec', cwd: startCwd, text: 'x'.repeat(300 * 1024) } }
  ]
  return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`
}

function write(path: string, contents: string | Buffer): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
  utimesSync(path, WRITTEN, WRITTEN)
  return path
}

describe('sweepDeletedWorkspaceChatHistory with Codex rollouts', () => {
  // Creating symlinks on Windows needs Developer Mode or admin rights.
  it.skipIf(process.platform === 'win32')(
    'deletes every name a rollout has across Codex homes unless any copy ran elsewhere',
    async () => {
      root = mkdtempSync(join(tmpdir(), 'orca-codex-history-'))
      vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
      const appWorkspaces = join(root, 'workspaces', 'app')
      mkdirSync(join(appWorkspaces, 'live'), { recursive: true })
      mkdirSync(join(root, 'repos', 'app'), { recursive: true })
      const gone = join(appWorkspaces, 'gone')
      const live = join(appWorkspaces, 'live')
      const system = join(root, 'codex')
      const managed = join(root, 'user-data', 'codex-runtime-home', 'home')
      const account = join(root, 'user-data', 'codex-accounts', 'a1', 'home')
      const homes = [system, managed, account]

      // Shared across homes by hardlink, archived under the account, and a stale link in the mirror.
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
      // A legacy copy's own bytes, set aside when its name was pointed at the source, past a gap
      // an interrupted cleanup left at .1.
      const aside = write(
        join(managed, ...DATED, `${NAME('1')}.orca-legacy-copy.2`),
        rollout(gone, [gone])
      )
      // What a swap leaves beside it: the empty probe, and an earlier attempt's unused reservation.
      const asideProbe = write(join(managed, ...DATED, `${NAME('1')}.orca-legacy-copy.probe`), '')
      const unusedReservation = write(
        join(managed, ...DATED, `${NAME('1')}.orca-legacy-copy.3`),
        ''
      )

      // Codex compressed the account's copy, breaking the link, and that copy was resumed in `live`.
      const resumed = write(join(system, ...DATED, NAME('2')), rollout(gone, [gone]))
      const resumedPacked = write(
        join(account, ...DATED, `${NAME('2')}.zst`),
        zstdCompressSync(rollout(gone, [gone, live]))
      )

      // Archived by Codex before it ever ran a turn, and hardlinked into a backup Orca doesn't know.
      const packedOnly = write(
        join(system, ...DATED, `${NAME('3')}.zst`),
        zstdCompressSync(rollout(gone))
      )
      mkdirSync(join(root, 'backup'))
      linkSync(packedOnly, join(root, 'backup', 'rollout.zst'))
      // A cross-volume bridge's symlink to it: removing the target first must not read as a change.
      const packedLink = join(account, ...DATED, `${NAME('3')}.zst`)
      symlinkSync(packedOnly, packedLink)

      // A reverted thread's rollout, named by thread id and rollout id.
      const reverted = write(
        join(
          system,
          ...DATED,
          NAME('6').replace('.jsonl', '_00000006-0000-4000-8000-000000000001.jsonl')
        ),
        rollout(gone, [gone])
      )

      // Resumed under an account and actively held open with an OS writer lock.
      const open = write(join(system, ...DATED, NAME('4')), rollout(gone, [gone]))
      mkdirSync(join(account, 'thread-writer-locks'), { recursive: true })
      const releaseOpenLock = await holdThreadLock(
        join(account, 'thread-writer-locks', '00000004-0000-4000-8000-000000000000.lock')
      )

      // Left behind with a stale (unlocked) lock file: must still be deleted.
      const staleLocked = write(join(system, ...DATED, NAME('7')), rollout(gone, [gone]))
      write(join(account, 'thread-writer-locks', '00000007-0000-4000-8000-000000000000.lock'), '')

      // Space returns only for files whose every link went; the backup keeps the last one's.
      const freed =
        statSync(shared).size +
        statSync(sharedPacked).size +
        statSync(sharedArchived).size +
        statSync(aside).size +
        statSync(reverted).size +
        statSync(staleLocked).size
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these store methods
      const store = {
        getSettings: () => ({
          workspaceDir: join(root, 'workspaces'),
          nestWorkspaces: true,
          workspaceDirHistory: []
        }),
        getRepos: () => [
          {
            id: 'app',
            path: join(root, 'repos', 'app'),
            displayName: 'app',
            badgeColor: '',
            addedAt: 0
          }
        ],
        getAllWorktreeMeta: () => ({}),
        getFolderWorkspaces: () => []
      } as unknown as RuntimeStore
      // AI Vault lists one name per rollout.
      const listed = [shared, resumed, packedOnly, reverted, open, staleLocked].map(
        (filePath) =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only the fields set here
          ({
            executionHostId: 'local',
            agent: 'codex',
            sessionId: filePath,
            cwd: gone,
            filePath,
            modifiedAt: WRITTEN.toISOString()
          }) as AiVaultSession
      )

      let result
      try {
        result = await sweepDeletedWorkspaceChatHistory({
          store,
          now: NOW,
          listSessions: async () => listed,
          isEnabled: () => true,
          deleteSessions: (targets, shouldDelete, stillGone, noteKept) =>
            deleteCodexRolloutsPermanently(
              targets,
              shouldDelete,
              async () => ({
                homes,
                protectedRoots: []
              }),
              undefined,
              stillGone,
              noteKept
            )
        })
      } finally {
        await releaseOpenLock()
      }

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
      expect([resumed, resumedPacked, open].filter(exists)).toEqual([resumed, resumedPacked, open])
      expect(result.transcripts).toEqual({ deleted: 4, failed: 0, freedBytes: freed })

      // A Codex that keeps no writer locks gives no proof a chat isn't open, so its chats stay.
      rmSync(join(account, 'thread-writer-locks'), { recursive: true })
      const lockless = write(join(system, ...DATED, NAME('5')), rollout(gone, [gone]))
      const locklessRun = await sweepDeletedWorkspaceChatHistory({
        store,
        now: NOW,
        listSessions: async () => [{ ...listed[0], filePath: lockless }],
        isEnabled: () => true,
        deleteSessions: (targets, shouldDelete) =>
          deleteCodexRolloutsPermanently(targets, shouldDelete, async () => ({
            homes,
            protectedRoots: []
          }))
      })
      expect(exists(lockless)).toBe(true)
      expect(locklessRun.transcripts).toEqual({ deleted: 0, failed: 0, freedBytes: 0 })
    }
  )
})

describe('deleteCodexRolloutsPermanently with forked chats', () => {
  it('keeps a rollout while a surviving fork reads its history, and deletes it after its forks', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-history-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    const fork = (cwd: string, parentId: string): string =>
      `${JSON.stringify({
        type: 'session_meta',
        payload: {
          id: 'fork',
          cwd,
          history_mode: 'paginated',
          history_base: { thread_id: parentId, end_ordinal_exclusive: 1, end_byte_offset: 10 }
        }
      })}\n`
    // A fork continued in a live folder reads its earlier turns from the gone folder's parent;
    // Codex skips a header line it can't parse, and reads one with no newline after it.
    const keptParent = write(join(home, ...DATED, NAME('7')), rollout('/gone'))
    const liveFork = write(
      join(home, ...DATED, NAME('8')),
      `{"type":"session_meta","payload":null}\n${fork('/live', '00000007-0000-4000-8000-000000000000').trimEnd()}`
    )
    // Both ran only in the gone folder; the parent is listed first.
    const goneParent = write(join(home, ...DATED, NAME('9')), rollout('/gone'))
    const goneFork = write(
      join(home, ...DATED, NAME('a')),
      fork('/gone', '00000009-0000-4000-8000-000000000000')
    )

    const result = await deleteCodexRolloutsPermanently(
      [keptParent, goneParent, goneFork].map((filePath) => ({ agent: 'codex', filePath })),
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] })
    )

    expect([keptParent, liveFork, goneParent, goneFork].filter(exists)).toEqual([
      keptParent,
      liveFork
    ])
    expect(result.deleted).toBe(2)
    expect(result.failed).toBe(0)

    // An unfinished empty rollout does not abort deleting unrelated old rollouts, and stays
    // uncached so once its header is written, the next sweep sees the fork and keeps its parent.
    const unrelated = write(join(home, ...DATED, NAME('b')), rollout('/gone'))
    const forkPath = join(home, ...DATED, NAME('c'))
    writeFileSync(forkPath, '')
    await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: unrelated }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] })
    )
    expect(exists(unrelated)).toBe(false)

    const nextParent = write(join(home, ...DATED, NAME('d')), rollout('/gone'))
    writeFileSync(forkPath, fork('/live', '0000000d-0000-4000-8000-000000000000'))
    utimesSync(forkPath, WRITTEN, WRITTEN)
    await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: nextParent }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] })
    )

    expect(exists(nextParent)).toBe(true)
  })
})

describe('deleteCodexRolloutsPermanently with a fork archived during the sweep', () => {
  it('keeps the parent of a fork created and archived between two deletions', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-history-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    mkdirSync(join(home, 'archived_sessions'), { recursive: true })
    // A fixed local day: the sweep re-lists only the dated folders around today.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 20, 12))
    const now = new Date(2026, 10, 20, 12)
    const today = join(
      home,
      'sessions',
      String(now.getFullYear()),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0')
    )
    mkdirSync(today, { recursive: true })
    // Settled long ago, so a later listing of it isn't repeated unless it changes.
    utimesSync(today, WRITTEN, WRITTEN)
    utimesSync(join(home, 'archived_sessions'), WRITTEN, WRITTEN)
    const first = write(join(home, ...DATED, NAME('d')), rollout('/gone'))
    const parent = write(join(home, ...DATED, NAME('e')), rollout('/gone'))
    const fork = `${JSON.stringify({
      type: 'session_meta',
      payload: { history_base: { thread_id: '0000000e-0000-4000-8000-000000000000' } }
    })}\n`

    await deleteCodexRolloutsPermanently(
      [first, parent].map((filePath) => ({ agent: 'codex', filePath })),
      async ({ filePath }) => {
        if (filePath === parent) {
          // Codex forks the parent into today's folder, then the user archives the fork.
          const forked = write(join(today, NAME('f')), fork)
          renameSync(forked, join(home, 'archived_sessions', NAME('f')))
        }
        return true
      },
      async () => ({ homes: [home], protectedRoots: [] })
    )

    vi.useRealTimers()
    expect([first, parent].filter(exists)).toEqual([parent])
  })
})

describe('deleteCodexRolloutsPermanently with a fork restored during the sweep', () => {
  // Restored as it was, with its old timestamp; Windows has no unreadable mode to set.
  const modes = process.platform === 'win32' ? [0o644] : [0o644, 0o000]
  const restores = [
    ...modes.map((mode) => ({ mode, packed: false })),
    { mode: 0o644, packed: true }
  ]
  it.each(restores)(
    'keeps the parent when its deleted fork comes back (%o)',
    async ({ mode, packed }) => {
      root = mkdtempSync(join(tmpdir(), 'orca-codex-history-'))
      vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
      const home = join(root, 'codex')
      mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(2026, 10, 20, 12))
      // An old dated folder: a refresh re-lists only today's, so the restored name itself is checked.
      const folder = join(home, ...DATED)
      const parent = write(join(folder, NAME('1')), rollout('/gone'))
      const forkContents = `${JSON.stringify({
        type: 'session_meta',
        payload: {
          cwd: '/gone',
          history_base: { thread_id: '00000001-0000-4000-8000-000000000000' }
        }
      })}\n`
      const fork = write(join(folder, NAME('2')), forkContents)
      let restoredAt: string | null = null

      await deleteCodexRolloutsPermanently(
        [parent, fork].map((filePath) => ({ agent: 'codex', filePath })),
        async ({ filePath }) => {
          if (filePath === parent && !exists(fork) && !exists(`${fork}.zst`)) {
            // A backup restores the fork after it was deleted, before the parent is retried.
            restoredAt = packed ? `${fork}.zst` : fork
            const restored = packed
              ? write(`${fork}.zst`, zstdCompressSync(forkContents))
              : write(fork, forkContents)
            chmodSync(restored, mode)
          }
          return true
        },
        async () => ({ homes: [home], protectedRoots: [] })
      )

      vi.useRealTimers()
      expect(restoredAt).not.toBeNull()
      expect(exists(restoredAt!)).toBe(true)
      expect(exists(parent)).toBe(true)
    }
  )
})

describe('deleteCodexRolloutsPermanently across many Codex homes', () => {
  it('deletes an unreferenced rollout when more homes have archives than one sweep re-lists', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-history-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const homes = Array.from({ length: 30 }, (_, index) => join(root, `home-${index}`))
    for (const home of homes) {
      mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
      mkdirSync(join(home, 'archived_sessions'), { recursive: true })
      utimesSync(join(home, 'archived_sessions'), WRITTEN, WRITTEN)
    }
    const target = write(join(homes[0], ...DATED, NAME('1')), rollout('/gone'))

    const result = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: target }],
      async () => true,
      async () => ({ homes, protectedRoots: [] })
    )

    expect(exists(target)).toBe(false)
    expect(result.deleted).toBe(1)
  })
})

describe('sweepDeletedWorkspaceChatHistory with large backlog, fresh and vanishing rollouts', () => {
  // Creates and sweeps 2,000 real rollout files on disk across gone workspace folders.
  it('deletes thousands of old rollouts while keeping fresh, live and locked ones', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-history-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const appWorkspaces = join(root, 'workspaces', 'app')
    const live = join(appWorkspaces, 'live')
    mkdirSync(live, { recursive: true })
    mkdirSync(join(root, 'repos', 'app'), { recursive: true })
    const home = join(root, 'codex')
    const locksDir = join(home, 'thread-writer-locks')
    mkdirSync(locksDir, { recursive: true })
    mkdirSync(join(home, 'archived_sessions'), { recursive: true })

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

    const compactRollout = (id: string, cwd: string): string =>
      `${JSON.stringify({
        type: 'session_meta',
        payload: {
          session_id: id,
          id,
          timestamp: WRITTEN.toISOString(),
          cwd,
          originator: 'codex_cli_rs',
          cli_version: '0.172.0'
        }
      })}\n${JSON.stringify({ type: 'turn_context', payload: { cwd } })}\n`

    const listedSession = (filePath: string, cwd: string, modifiedAt: string): AiVaultSession =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only the fields set here
      ({
        executionHostId: 'local',
        agent: 'codex',
        sessionId: filePath,
        cwd,
        filePath,
        modifiedAt
      }) as AiVaultSession

    const totalOld = 2000
    const todayCount = 40
    const oldPaths: string[] = []
    const listed: AiVaultSession[] = []
    for (let index = 1; index <= totalOld; index += 1) {
      const gone = join(appWorkspaces, `gone-${index % 10}`)
      const inToday = index <= todayCount
      const fileName = NUMBERED_NAME(inToday ? todayDate : '2026-11-01', index)
      const folder = inToday ? todayFolder : oldFolder
      const id = `${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`
      const filePath = write(join(folder, fileName), compactRollout(id, gone))
      oldPaths.push(filePath)
      // Stale (unlocked) lock files on several targets must not block deletion.
      if (index <= 5) {
        writeFileSync(join(locksDir, `${id}.lock`), '')
      }
      listed.push(listedSession(filePath, gone, WRITTEN.toISOString()))
    }

    // One fresh (<10 min) unfinished rollout in today's folder: must be kept and must not abort the sweep.
    const freshPath = join(todayFolder, NUMBERED_NAME(todayDate, 900001))
    writeFileSync(freshPath, '')
    listed.push(
      listedSession(
        freshPath,
        join(appWorkspaces, 'gone-0'),
        new Date(now.getTime() - 60_000).toISOString()
      )
    )

    // One rollout that vanishes mid-walk (between readdir and header read): must not clear walkedRoots.
    const vanishingPath = write(
      join(oldFolder, NUMBERED_NAME('2026-11-01', 900002)),
      compactRollout('00900002-0000-4000-8000-000000000000', join(appWorkspaces, 'gone-0'))
    )

    // One rollout in a live workspace and one actively locked rollout to verify per-rule kept logging.
    const livePath = write(
      join(oldFolder, NUMBERED_NAME('2026-11-01', 900003)),
      compactRollout('00900003-0000-4000-8000-000000000000', live)
    )
    const activeLockedId = '00900004-0000-4000-8000-000000000000'
    const activeLockedPath = write(
      join(oldFolder, NUMBERED_NAME('2026-11-01', 900004)),
      compactRollout(activeLockedId, join(appWorkspaces, 'gone-0'))
    )
    listed.push(
      listedSession(livePath, live, WRITTEN.toISOString()),
      listedSession(activeLockedPath, join(appWorkspaces, 'gone-0'), WRITTEN.toISOString())
    )

    // Settle folder timestamps so initial walk starts settled.
    utimesSync(todayFolder, WRITTEN, WRITTEN)
    utimesSync(join(home, 'archived_sessions'), WRITTEN, WRITTEN)

    let sessionsRootWalks = 0
    let vanished = false
    onReaddir = (folder) => {
      if (folder.endsWith('/sessions') || folder.endsWith('\\sessions')) {
        sessionsRootWalks += 1
      }
      if (!vanished && folder.endsWith(join('2026', '11', '01')) && exists(vanishingPath)) {
        vanished = true
        unlinkSync(vanishingPath)
      }
    }

    const infoLogs: string[] = []
    vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      infoLogs.push(args.map(String).join(' '))
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these store methods
    const store = {
      getSettings: () => ({
        workspaceDir: join(root, 'workspaces'),
        nestWorkspaces: true,
        workspaceDirHistory: []
      }),
      getRepos: () => [
        {
          id: 'app',
          path: join(root, 'repos', 'app'),
          displayName: 'app',
          badgeColor: '',
          addedAt: 0
        }
      ],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => []
    } as unknown as RuntimeStore

    const releaseActiveLock = await holdThreadLock(join(locksDir, `${activeLockedId}.lock`))
    let result
    try {
      const references = (
        await import('../../../codex/history/cleanup/codex-rollout-history-references')
      ).createCodexRolloutHistoryReferences(join(root, 'user-data', 'bases.json'))
      result = await sweepDeletedWorkspaceChatHistory({
        store,
        now: now.getTime(),
        listSessions: async () => listed,
        isEnabled: () => true,
        deleteSessions: (targets, shouldDelete, stillGone, noteKept) =>
          deleteCodexRolloutsPermanently(
            targets,
            shouldDelete,
            async () => ({ homes: [home], protectedRoots: [] }),
            references,
            stillGone,
            noteKept
          )
      })
      await references.save()
    } finally {
      await releaseActiveLock()
    }

    expect(vanished).toBe(true)
    expect(sessionsRootWalks).toBe(1)
    expect(result.transcripts.deleted).toBe(totalOld)
    expect(result.transcripts.failed).toBe(0)
    expect(oldPaths.filter(exists)).toEqual([])
    expect(exists(freshPath)).toBe(true)
    expect(exists(livePath)).toBe(true)
    expect(exists(activeLockedPath)).toBe(true)

    const summary = infoLogs.find((line) => line.includes('Chat history sweep finished:'))
    expect(summary).toBeDefined()
    expect(summary).toContain(`deleted=${totalOld}`)
    expect(summary).toContain('idleGrace:1')
    expect(summary).toContain('stillExists:1')
    expect(summary).toContain('openInCodex:1')
  }, 60_000)

  it('logs when genuine external folder churn exhausts RELISTS_PER_SWEEP', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-history-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    const archived = join(home, 'archived_sessions')
    mkdirSync(archived, { recursive: true })
    utimesSync(archived, WRITTEN, WRITTEN)

    const targets = Array.from({ length: 28 }, (_, index) =>
      write(join(home, ...DATED, NUMBERED_NAME('2026-11-01', index + 1)), rollout('/gone'))
    )
    const infoLogs: string[] = []
    vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      infoLogs.push(args.map(String).join(' '))
    })

    let externalBump = 0
    const keptReasons: string[] = []
    const references = (
      await import('../../../codex/history/cleanup/codex-rollout-history-references')
    ).createCodexRolloutHistoryReferences(join(root, 'user-data', 'relist-cap-bases.json'))
    let totalDeleted = 0
    for (const filePath of targets) {
      const result = await deleteCodexRolloutsPermanently(
        [{ agent: 'codex', filePath }],
        async () => {
          // Simulate an external archive arriving before each batch with a settled timestamp.
          externalBump += 1
          const stamp = new Date(WRITTEN.getTime() + externalBump * 60_000)
          utimesSync(archived, stamp, stamp)
          return true
        },
        async () => ({ homes: [home], protectedRoots: [] }),
        references,
        async () => true,
        (reason) => keptReasons.push(reason)
      )
      totalDeleted += result.deleted
    }
    await references.save()

    expect(totalDeleted).toBe(25)
    expect(keptReasons).toEqual(['relistCap', 'relistCap', 'relistCap'])
    expect(infoLogs.some((line) => line.includes('folder re-list cap reached'))).toBe(true)
  })

  it('discovers a fork written to today right after our own unlink in today', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-history-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    const now = new Date()
    const todayParts = [
      String(now.getFullYear()),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0')
    ]
    const todayDate = todayParts.join('-')
    const todayFolder = join(home, 'sessions', ...todayParts)
    mkdirSync(todayFolder, { recursive: true })

    const first = write(join(todayFolder, NUMBERED_NAME(todayDate, 1)), rollout('/gone'))
    const parentId = '00000002-0000-4000-8000-000000000000'
    const parent = write(join(todayFolder, NUMBERED_NAME(todayDate, 2)), rollout('/gone'))
    utimesSync(todayFolder, WRITTEN, WRITTEN)

    const references = (
      await import('../../../codex/history/cleanup/codex-rollout-history-references')
    ).createCodexRolloutHistoryReferences(join(root, 'user-data', 'own-unlink-bases.json'))

    // Batch 1 unlinks `first` from today's folder.
    const firstResult = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: first }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      references
    )
    expect(firstResult.deleted).toBe(1)

    // Immediately (same clock tick) Codex creates a fork in today's folder referencing `parent`.
    const forkContents = `${JSON.stringify({
      type: 'session_meta',
      payload: {
        cwd: '/live',
        history_base: { thread_id: parentId, end_ordinal_exclusive: 1, end_byte_offset: 10 }
      }
    })}\n`
    writeFileSync(join(todayFolder, NUMBERED_NAME(todayDate, 3)), forkContents)

    // Batch 2 must re-list today's folder and keep `parent` even though Batch 1 unlinked there.
    const secondResult = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: parent }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      references
    )
    await references.save()

    expect(secondResult.deleted).toBe(0)
    expect(exists(first)).toBe(false)
    expect(exists(parent)).toBe(true)
  })
})

/** Dangling links count: they block the name for later links. */
function exists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}
