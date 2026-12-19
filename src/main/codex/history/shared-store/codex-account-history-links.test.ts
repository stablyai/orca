import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { zstdCompressSync } from 'node:zlib'
import { spawnProcess } from '@orca/process-host'
import { afterEach, describe, expect, it } from 'vitest'
import { shareCodexAccountHistory, unshareCodexAccountHistory } from './codex-account-history-links'

const ROLLOUT = 'rollout-2026-11-14T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.jsonl'
const OTHER = 'rollout-2026-11-14T11-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c.jsonl'
const DAY = join('2026', '11', '14')

// Holds a thread lock the way Codex does: flock on macOS and Linux, LockFileEx on Windows.
async function holdThreadLock(lock: string): Promise<() => Promise<void>> {
  const windows = process.platform === 'win32'
  const holder = spawnProcess({
    program: windows ? 'powershell.exe' : '/usr/bin/perl',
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

const roots: string[] = []
// Without a platform, the home is one Orca manages on this host, as share runs it in the app.
function fixture(platform?: NodeJS.Platform) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-account-history-')))
  roots.push(root)
  const store = join(root, 'store')
  const account = join(root, 'account')
  mkdirSync(join(store, 'sessions', DAY), { recursive: true })
  mkdirSync(join(account, 'sessions', DAY), { recursive: true })
  if (!platform && process.platform === 'win32') {
    writeFileSync(join(account, '.orca-managed-home'), 'account-1\n')
  }
  const pending = join(root, 'index-pending')
  const warnings: unknown[] = []
  const share = () =>
    shareCodexAccountHistory({
      accountHome: account,
      storeHome: store,
      sqliteHome: store,
      indexPendingDir: pending,
      platform: platform ?? process.platform,
      onWarning: (error) => warnings.push(error)
    })
  const unshare = () =>
    unshareCodexAccountHistory({
      accountHome: account,
      storeHome: store,
      onWarning: (error) => warnings.push(error)
    })
  return { store, account, pending, warnings, share, unshare }
}
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('shareCodexAccountHistory', () => {
  it('links history into the store, keeps the store copy of a conflict and the login and memories private', async () => {
    const f = fixture()
    writeFileSync(join(f.store, 'sessions', DAY, ROLLOUT), 'store version\n')
    writeFileSync(join(f.account, 'sessions', DAY, ROLLOUT), 'account version\n')
    writeFileSync(join(f.account, 'sessions', DAY, OTHER), 'account only\n')
    writeFileSync(join(f.account, 'auth.json'), '{"account":"a"}')
    mkdirSync(join(f.account, 'memories'))
    writeFileSync(join(f.account, 'memories', 'note.md'), 'remember\n')
    mkdirSync(join(f.store, 'memories_v2'))
    mkdirSync(join(f.store, 'app-server-control'))
    mkdirSync(join(f.account, 'log'))

    expect(await f.share()).toBe('shared')

    expect(realpathSync(join(f.account, 'sessions'))).toBe(join(f.store, 'sessions'))
    expect(lstatSync(join(f.account, 'memories')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(f.account, 'memories', 'note.md'), 'utf8')).toBe('remember\n')
    expect(existsSync(join(f.store, 'memories'))).toBe(false)
    expect(existsSync(join(f.account, 'memories_v2'))).toBe(false)
    expect(readFileSync(join(f.store, 'sessions', DAY, ROLLOUT), 'utf8')).toBe('store version\n')
    expect(readFileSync(join(f.store, 'sessions', DAY, OTHER), 'utf8')).toBe('account only\n')
    expect(readFileSync(join(f.account, 'sessions.orca-profile-merge', DAY, ROLLOUT), 'utf8')).toBe(
      'account version\n'
    )
    expect(readdirSync(f.pending)).toEqual([OTHER])
    expect(readFileSync(join(f.account, 'config.toml'), 'utf8')).toBe(
      `sqlite_home = ${JSON.stringify(f.store)} # orca: Codex history shared across accounts\n`
    )
    expect(lstatSync(join(f.account, 'auth.json')).isFile()).toBe(true)
    expect(lstatSync(join(f.account, 'log')).isSymbolicLink()).toBe(false)
    expect(existsSync(join(f.account, 'app-server-control'))).toBe(false)
  })

  it('migrates stale store memories links back to real folders and leaves external links alone', async () => {
    const f = fixture()
    mkdirSync(join(f.store, 'memories', 'rollout_summaries'), { recursive: true })
    writeFileSync(join(f.store, 'memories', 'MEMORY.md'), 'store notes\n')
    writeFileSync(join(f.store, 'memories', 'rollout_summaries', 'r1.md'), 'summary\n')
    mkdirSync(join(f.store, 'memories_v2'), { recursive: true })
    writeFileSync(join(f.store, 'memories_v2', 'MEMORY.md'), 'v2 notes\n')
    const outside = join(f.account, '..', 'external-memories')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'custom.md'), 'user link\n')

    expect(await f.share()).toBe('shared')
    symlinkSync(join(f.store, 'memories'), join(f.account, 'memories'), 'junction')
    symlinkSync(join(f.store, 'memories_v2'), join(f.account, 'memories_v2'), 'junction')
    symlinkSync(
      join(f.store, 'memories_extensions'),
      join(f.account, 'memories_extensions'),
      'junction'
    )
    symlinkSync(outside, join(f.account, 'memories_v3'), 'junction')

    expect(await f.share()).toBe('shared')

    expect(lstatSync(join(f.account, 'memories')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(f.account, 'memories', 'MEMORY.md'), 'utf8')).toBe('store notes\n')
    expect(readFileSync(join(f.account, 'memories', 'rollout_summaries', 'r1.md'), 'utf8')).toBe(
      'summary\n'
    )
    expect(readFileSync(join(f.store, 'memories', 'MEMORY.md'), 'utf8')).toBe('store notes\n')
    expect(lstatSync(join(f.account, 'memories_v2')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(f.account, 'memories_v2', 'MEMORY.md'), 'utf8')).toBe('v2 notes\n')
    expect(existsSync(join(f.account, 'memories_extensions'))).toBe(false)
    expect(lstatSync(join(f.account, 'memories_v3')).isSymbolicLink()).toBe(true)
    expect(realpathSync(join(f.account, 'memories_v3'))).toBe(outside)
    expect(existsSync(join(f.account, '.orca-memories-migration'))).toBe(false)
    expect(f.warnings).toEqual([])
  })

  it('recovers unique notes from legacy memories.orca-profile-merge folders without clobbering', async () => {
    const f = fixture()
    mkdirSync(join(f.store, 'memories', 'rollout_summaries'), { recursive: true })
    writeFileSync(join(f.store, 'memories', 'MEMORY.md'), 'store index\n')
    expect(await f.share()).toBe('shared')

    // Case 1: old build linked memories and left an undrained merge folder (unique + conflicting files).
    symlinkSync(join(f.store, 'memories'), join(f.account, 'memories'), 'junction')
    mkdirSync(join(f.account, 'memories.orca-profile-merge', 'rollout_summaries'), {
      recursive: true
    })
    writeFileSync(join(f.account, 'memories.orca-profile-merge', 'MEMORY.md'), 'older local\n')
    writeFileSync(
      join(f.account, 'memories.orca-profile-merge', 'rollout_summaries', 'unique.md'),
      'account unique\n'
    )
    // Case 2: old build crashed after renaming memories_v2 to pending before creating a link.
    mkdirSync(join(f.account, 'memories_v2.orca-profile-merge'), { recursive: true })
    writeFileSync(join(f.account, 'memories_v2.orca-profile-merge', 'MEMORY.md'), 'v2 pending\n')

    expect(await f.share()).toBe('shared')

    expect(lstatSync(join(f.account, 'memories')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(f.account, 'memories', 'MEMORY.md'), 'utf8')).toBe('store index\n')
    expect(
      readFileSync(join(f.account, 'memories', 'rollout_summaries', 'unique.md'), 'utf8')
    ).toBe('account unique\n')
    // Conflicting pre-share file stays safely in the merge folder; unique file moved out.
    expect(readFileSync(join(f.account, 'memories.orca-profile-merge', 'MEMORY.md'), 'utf8')).toBe(
      'older local\n'
    )
    expect(
      existsSync(join(f.account, 'memories.orca-profile-merge', 'rollout_summaries', 'unique.md'))
    ).toBe(false)
    expect(readFileSync(join(f.account, 'memories_v2', 'MEMORY.md'), 'utf8')).toBe('v2 pending\n')
    expect(existsSync(join(f.account, 'memories_v2.orca-profile-merge'))).toBe(false)
    expect(f.warnings).toEqual([])

    // Case 3: blocked target (file at memories_v3) keeps user file untouched and reports incomplete.
    writeFileSync(join(f.account, 'memories_v3'), 'user file\n')
    mkdirSync(join(f.account, 'memories_v3.orca-profile-merge'), { recursive: true })
    writeFileSync(join(f.account, 'memories_v3.orca-profile-merge', 'MEMORY.md'), 'pending v3\n')
    expect(await f.share()).toBe('incomplete')
    expect(readFileSync(join(f.account, 'memories_v3'), 'utf8')).toBe('user file\n')
    expect(
      readFileSync(join(f.account, 'memories_v3.orca-profile-merge', 'MEMORY.md'), 'utf8')
    ).toBe('pending v3\n')
    expect(f.warnings.length).toBeGreaterThan(0)
  })

  it('recovers interrupted memories migrations and leaves failed passes retryable', async () => {
    const f = fixture()
    mkdirSync(join(f.store, 'memories'), { recursive: true })
    writeFileSync(join(f.store, 'memories', 'MEMORY.md'), 'fresh store\n')
    expect(await f.share()).toBe('shared')

    // Blocked staging path fails without dropping the link and keeps the pass incomplete.
    symlinkSync(join(f.store, 'memories'), join(f.account, 'memories'), 'junction')
    writeFileSync(join(f.account, '.orca-memories-migration'), 'blocked')
    expect(await f.share()).toBe('incomplete')
    expect(lstatSync(join(f.account, 'memories')).isSymbolicLink()).toBe(true)
    expect(f.warnings.length).toBeGreaterThan(0)

    // Unblocked retry with an abandoned .tmp stage cleans up and completes migration.
    rmSync(join(f.account, '.orca-memories-migration'))
    mkdirSync(join(f.account, '.orca-memories-migration', 'memories.tmp'), { recursive: true })
    writeFileSync(join(f.account, '.orca-memories-migration', 'memories.tmp', 'partial.md'), 'old')
    f.warnings.length = 0
    expect(await f.share()).toBe('shared')
    expect(lstatSync(join(f.account, 'memories')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(f.account, 'memories', 'MEMORY.md'), 'utf8')).toBe('fresh store\n')
    expect(existsSync(join(f.account, 'memories', 'partial.md'))).toBe(false)
    expect(existsSync(join(f.account, '.orca-memories-migration'))).toBe(false)

    // Interrupted swap (.ready exists, link already removed): finishes moving into place.
    rmSync(join(f.account, 'memories'), { recursive: true })
    mkdirSync(join(f.account, '.orca-memories-migration', 'memories.ready'), { recursive: true })
    writeFileSync(
      join(f.account, '.orca-memories-migration', 'memories.ready', 'MEMORY.md'),
      'staged copy\n'
    )
    expect(await f.share()).toBe('shared')
    expect(readFileSync(join(f.account, 'memories', 'MEMORY.md'), 'utf8')).toBe('staged copy\n')
    expect(existsSync(join(f.account, '.orca-memories-migration'))).toBe(false)

    // Mid-swap race (.ready exists alongside a newly created real folder): merges missing files only.
    writeFileSync(join(f.account, 'memories', 'MEMORY.md'), 'newer local\n')
    mkdirSync(join(f.account, '.orca-memories-migration', 'memories.ready'), { recursive: true })
    writeFileSync(
      join(f.account, '.orca-memories-migration', 'memories.ready', 'MEMORY.md'),
      'older staged\n'
    )
    writeFileSync(
      join(f.account, '.orca-memories-migration', 'memories.ready', 'summary.md'),
      'restored summary\n'
    )
    expect(await f.share()).toBe('shared')
    expect(readFileSync(join(f.account, 'memories', 'MEMORY.md'), 'utf8')).toBe('newer local\n')
    expect(readFileSync(join(f.account, 'memories', 'summary.md'), 'utf8')).toBe(
      'restored summary\n'
    )
    expect(existsSync(join(f.account, '.orca-memories-migration'))).toBe(false)
  })

  it('drops a hard-linked duplicate name but still owes the store its index row', async () => {
    const f = fixture()
    writeFileSync(join(f.store, 'sessions', DAY, ROLLOUT), 'same file\n')
    linkSync(join(f.store, 'sessions', DAY, ROLLOUT), join(f.account, 'sessions', DAY, ROLLOUT))

    await f.share()

    expect(readFileSync(join(f.store, 'sessions', DAY, ROLLOUT), 'utf8')).toBe('same file\n')
    expect(existsSync(join(f.account, 'sessions.orca-profile-merge'))).toBe(false)
    expect(readdirSync(f.pending)).toEqual([ROLLOUT])
    expect(f.warnings).toEqual([])
  })

  it('shares again after sharing was turned off and on, with earlier conflicts still kept', async () => {
    const f = fixture()
    writeFileSync(join(f.store, 'sessions', DAY, ROLLOUT), 'store version\n')
    writeFileSync(join(f.account, 'sessions', DAY, ROLLOUT), 'account version\n')
    await f.share()
    await f.unshare()
    mkdirSync(join(f.account, 'sessions', DAY), { recursive: true })
    writeFileSync(join(f.account, 'sessions', DAY, OTHER), 'private while off\n')

    expect(await f.share()).toBe('shared')

    expect(realpathSync(join(f.account, 'sessions'))).toBe(join(f.store, 'sessions'))
    expect(readFileSync(join(f.store, 'sessions', DAY, OTHER), 'utf8')).toBe('private while off\n')
    expect(readFileSync(join(f.account, 'sessions.orca-profile-merge', DAY, ROLLOUT), 'utf8')).toBe(
      'account version\n'
    )
  })

  it('keeps one form of a rollout in the store and sets the other aside', async () => {
    const f = fixture()
    const at = (path: string, seconds: number) => utimesSync(path, seconds, seconds)
    const compressed = zstdCompressSync(Buffer.from('plain\n'))
    const storeDay = join(f.store, 'sessions', DAY)
    const accountDay = join(f.account, 'sessions', DAY)
    writeFileSync(join(storeDay, `${ROLLOUT}.zst`), compressed)
    at(join(storeDay, `${ROLLOUT}.zst`), 1000)
    writeFileSync(join(accountDay, ROLLOUT), 'plain\n')
    at(join(accountDay, ROLLOUT), 1000)
    writeFileSync(join(storeDay, `${OTHER}.zst`), compressed)
    at(join(storeDay, `${OTHER}.zst`), 1000)
    writeFileSync(join(accountDay, OTHER), 'plain\nappended after compression\n')
    at(join(accountDay, OTHER), 2000)
    // A day the store lacks, holding both forms, merges file by file.
    const newDay = join(f.account, 'sessions', '2026', '11', '15')
    mkdirSync(newDay, { recursive: true })
    writeFileSync(join(newDay, ROLLOUT), 'plain\n')
    writeFileSync(join(newDay, `${ROLLOUT}.zst`), compressed)
    at(join(newDay, ROLLOUT), 1000)
    at(join(newDay, `${ROLLOUT}.zst`), 1000)
    writeFileSync(join(f.account, 'state_5.sqlite'), 'db')

    expect(await f.share()).toBe('shared')

    expect(readdirSync(storeDay).sort()).toEqual([`${ROLLOUT}.zst`, OTHER, `${OTHER}.zst`])
    expect(readdirSync(join(f.store, 'sessions', '2026', '11', '15'))).toEqual([`${ROLLOUT}.zst`])
    const setAside = join(f.account, '.orca-set-aside-rollouts', 'sessions', '2026', '11')
    expect(readdirSync(join(setAside, '14'))).toEqual([ROLLOUT])
    expect(readdirSync(join(setAside, '15'))).toEqual([ROLLOUT])
    const manifest = JSON.parse(readFileSync(join(f.account, '.orca-history-cleanup.json'), 'utf8'))
    expect(manifest).toMatchObject({
      version: 1,
      sharedPasses: 1,
      databases: [{ path: 'state_5.sqlite', bytes: 2 }]
    })
  })

  it('renames the ownership marker before a Windows home gets junctions', async () => {
    const f = fixture('win32')
    writeFileSync(join(f.account, '.orca-managed-home'), 'account-1\n')
    writeFileSync(join(f.account, 'history.jsonl'), '{"id":"legacy"}\n')

    expect(await f.share()).toBe('shared')

    expect(existsSync(join(f.account, '.orca-managed-home'))).toBe(false)
    expect(readFileSync(join(f.account, '.orca-managed-home-linked'), 'utf8')).toBe('account-1\n')
    expect(readFileSync(join(f.account, 'history.jsonl'), 'utf8')).toBe('{"id":"legacy"}\n')
  })

  it('links nothing into a Windows home without an ownership marker', async () => {
    const f = fixture('win32')

    expect(await f.share()).toBe('private')

    expect(lstatSync(join(f.account, 'sessions')).isSymbolicLink()).toBe(false)
  })

  it('waits while a Codex holds a thread lock, and shares once only a stale lock is left', async () => {
    const f = fixture()
    const lock = join(f.account, 'thread-writer-locks', '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c.lock')
    mkdirSync(join(f.account, 'thread-writer-locks'))
    writeFileSync(lock, '')
    writeFileSync(join(f.account, 'sessions', DAY, OTHER), 'account only\n')
    const release = await holdThreadLock(lock)

    try {
      expect(await f.share()).toBe('busy')
    } finally {
      await release()
    }
    expect(lstatSync(join(f.account, 'sessions')).isSymbolicLink()).toBe(false)

    expect(await f.share()).toBe('shared')
    expect(readFileSync(join(f.store, 'sessions', DAY, OTHER), 'utf8')).toBe('account only\n')
  })

  it('clears stale copies of one thread lock in both homes, so no two files can guard it', async () => {
    const f = fixture()
    const name = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c.lock'
    for (const home of [f.account, f.store]) {
      mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
      writeFileSync(join(home, 'thread-writer-locks', name), '')
    }

    expect(await f.share()).toBe('shared')

    expect(lstatSync(join(f.account, 'thread-writer-locks')).isSymbolicLink()).toBe(true)
    expect(existsSync(join(f.store, 'thread-writer-locks', name))).toBe(false)
  })

  it('keeps history apart while a thread lock the merge kept beside the store copy is held', async () => {
    const f = fixture()
    const kept = join(f.account, 'thread-writer-locks.orca-profile-merge')
    const lock = join(kept, '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c.lock')
    mkdirSync(join(f.store, 'thread-writer-locks'))
    symlinkSync(
      join(f.store, 'thread-writer-locks'),
      join(f.account, 'thread-writer-locks'),
      'junction'
    )
    mkdirSync(kept)
    writeFileSync(lock, '')
    const release = await holdThreadLock(lock)

    try {
      expect(await f.share()).toBe('busy')
    } finally {
      await release()
    }
    expect(lstatSync(join(f.account, 'sessions')).isSymbolicLink()).toBe(false)

    expect(await f.share()).toBe('shared')
    expect(existsSync(lock)).toBe(false)
  })
})

describe('unshareCodexAccountHistory', () => {
  it('gives the home fresh private folders and sets its old databases aside', async () => {
    const f = fixture()
    writeFileSync(join(f.account, 'sessions', DAY, OTHER), 'shared earlier\n')
    await f.share()
    writeFileSync(join(f.account, 'state_5.sqlite'), 'pre-share index')

    await f.unshare()

    expect(lstatSync(join(f.account, 'sessions')).isSymbolicLink()).toBe(false)
    expect(readdirSync(join(f.account, 'sessions'))).toEqual([])
    expect(readFileSync(join(f.account, 'config.toml'), 'utf8')).toBe('')
    expect(readFileSync(join(f.store, 'sessions', DAY, OTHER), 'utf8')).toBe('shared earlier\n')
    expect(existsSync(join(f.account, 'state_5.sqlite'))).toBe(false)
    const [held] = readdirSync(join(f.account, '.orca-pre-share-db'))
    expect(
      readFileSync(join(f.account, '.orca-pre-share-db', held, 'state_5.sqlite'), 'utf8')
    ).toBe('pre-share index')
  })

  // Windows only grants file-symlink creation to privileged users.
  it.skipIf(process.platform === 'win32')(
    'keeps a user-made file symlink that resolves beside the store copy',
    async () => {
      const f = fixture()
      writeFileSync(join(f.store, 'AGENTS.md'), 'shared instructions\n')
      symlinkSync(join(f.store, 'AGENTS.md'), join(f.account, 'AGENTS.md'))

      await f.unshare()

      expect(lstatSync(join(f.account, 'AGENTS.md')).isSymbolicLink()).toBe(true)
      expect(readFileSync(join(f.account, 'AGENTS.md'), 'utf8')).toBe('shared instructions\n')
    }
  )

  it('migrates a stale store memories link into a real folder when unsharing', async () => {
    const f = fixture()
    mkdirSync(join(f.store, 'memories'), { recursive: true })
    writeFileSync(join(f.store, 'memories', 'MEMORY.md'), 'shared notes\n')
    await f.share()
    symlinkSync(join(f.store, 'memories'), join(f.account, 'memories'), 'junction')
    writeFileSync(join(f.account, '.orca-memories-migration'), 'blocked')

    // Failed memories migration keeps unshare retryable without leaving .orca-unshare-pending behind.
    expect(await f.unshare()).toBe(false)
    expect(existsSync(join(f.account, '.orca-unshare-pending'))).toBe(false)
    expect(lstatSync(join(f.account, 'sessions')).isSymbolicLink()).toBe(false)
    expect(lstatSync(join(f.account, 'memories')).isSymbolicLink()).toBe(true)

    // A private DB created after unsharing survives the retry that finishes migrating memories.
    writeFileSync(join(f.account, 'state_5.sqlite'), 'new private db')
    rmSync(join(f.account, '.orca-memories-migration'))
    f.warnings.length = 0
    expect(await f.unshare()).toBe(true)

    expect(lstatSync(join(f.account, 'memories')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(f.account, 'memories', 'MEMORY.md'), 'utf8')).toBe('shared notes\n')
    expect(readFileSync(join(f.store, 'memories', 'MEMORY.md'), 'utf8')).toBe('shared notes\n')
    expect(readFileSync(join(f.account, 'state_5.sqlite'), 'utf8')).toBe('new private db')
    expect(f.warnings).toEqual([])
  })

  it('removes a dangling thread-writer-locks link without moving live private databases aside', async () => {
    const f = fixture()
    expect(await f.share()).toBe('shared')
    expect(await f.unshare()).toBe(true)
    expect(existsSync(join(f.account, '.orca-pre-share-db'))).toBe(false)
    writeFileSync(join(f.account, 'state_5.sqlite'), 'live private index')

    rmSync(join(f.store, 'thread-writer-locks'), { recursive: true, force: true })

    expect(await f.unshare()).toBe(true)
    expect(f.warnings).toEqual([])
    expect(readdirSync(f.account)).not.toContain('thread-writer-locks')
    expect(readFileSync(join(f.account, 'state_5.sqlite'), 'utf8')).toBe('live private index')
    expect(existsSync(join(f.account, '.orca-pre-share-db'))).toBe(false)
    expect(existsSync(join(f.account, '.orca-unshare-pending'))).toBe(false)
  })
})

function snapshotTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )) {
      const full = join(current, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(full, rel)
      } else {
        out[rel] = readFileSync(full, 'base64')
      }
    }
  }
  walk(dir, '')
  return out
}

describe('history links follow the store given', () => {
  it.each([process.platform, 'win32'] as const)(
    'relinks any mix of links to A and B onto C in one share pass on %s while keeping A and B byte-identical',
    async (platform) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-history-switch-')))
      roots.push(root)
      const storeA = join(root, 'store-a')
      const storeB = join(root, 'store-b')
      const storeC = join(root, 'store-c')
      const account = join(root, 'account')
      const pending = join(root, 'index-pending')
      const warnings: unknown[] = []

      for (const [store, tag] of [
        [storeA, 'A'],
        [storeB, 'B'],
        [storeC, 'C']
      ] as const) {
        for (const dir of [
          'thread-writer-locks',
          'sessions',
          'archived_sessions',
          'rollout-migrations'
        ]) {
          mkdirSync(join(store, dir), { recursive: true })
        }
        mkdirSync(join(store, 'sessions', DAY), { recursive: true })
        writeFileSync(join(store, 'sessions', DAY, ROLLOUT), `from ${tag}\n`)
        mkdirSync(join(store, `extra-${tag.toLowerCase()}`), { recursive: true })
        writeFileSync(join(store, `extra-${tag.toLowerCase()}`, 'note.txt'), `${tag}\n`)
      }
      if (process.platform !== 'win32') {
        writeFileSync(join(storeA, 'AGENTS.md'), 'instructions A\n')
      }
      const snapA = snapshotTree(storeA)
      const snapB = snapshotTree(storeB)

      mkdirSync(account, { recursive: true })
      if (platform === 'win32') {
        writeFileSync(join(account, '.orca-managed-home'), 'account-1\n')
      }
      writeFileSync(join(account, 'auth.json'), '{"account":"1"}\n')
      mkdirSync(join(account, 'memories'), { recursive: true })
      writeFileSync(join(account, 'memories', 'note.md'), 'private\n')
      writeFileSync(
        join(account, 'config.toml'),
        `sqlite_home = ${JSON.stringify(storeA)} # orca: Codex history shared across accounts\n`
      )
      symlinkSync(
        join(storeA, 'thread-writer-locks'),
        join(account, 'thread-writer-locks'),
        'junction'
      )
      symlinkSync(join(storeA, 'sessions'), join(account, 'sessions'), 'junction')
      symlinkSync(join(storeB, 'archived_sessions'), join(account, 'archived_sessions'), 'junction')
      symlinkSync(
        join(storeA, 'rollout-migrations'),
        join(account, 'rollout-migrations'),
        'junction'
      )
      symlinkSync(join(storeA, 'extra-a'), join(account, 'extra-a'), 'junction')
      symlinkSync(join(storeB, 'extra-b'), join(account, 'extra-b'), 'junction')
      if (process.platform !== 'win32') {
        symlinkSync(join(storeA, 'AGENTS.md'), join(account, 'AGENTS.md'))
      }

      const result = await shareCodexAccountHistory({
        accountHome: account,
        storeHome: storeC,
        sqliteHome: storeC,
        indexPendingDir: pending,
        platform,
        onWarning: (error) => warnings.push(error)
      })

      expect(result).toBe('shared')
      expect(warnings).toEqual([])
      for (const dir of [
        'thread-writer-locks',
        'sessions',
        'archived_sessions',
        'rollout-migrations',
        'extra-c'
      ]) {
        expect(lstatSync(join(account, dir)).isSymbolicLink()).toBe(true)
        expect(realpathSync(join(account, dir))).toBe(join(storeC, dir))
      }
      expect(existsSync(join(account, 'extra-a'))).toBe(false)
      expect(existsSync(join(account, 'extra-b'))).toBe(false)
      expect(readFileSync(join(account, 'config.toml'), 'utf8')).toBe(
        `sqlite_home = ${JSON.stringify(storeC)} # orca: Codex history shared across accounts\n`
      )
      expect(readFileSync(join(account, 'auth.json'), 'utf8')).toBe('{"account":"1"}\n')
      expect(readFileSync(join(account, 'memories', 'note.md'), 'utf8')).toBe('private\n')
      if (process.platform !== 'win32') {
        expect(lstatSync(join(account, 'AGENTS.md')).isSymbolicLink()).toBe(true)
      }
      expect(snapshotTree(storeA)).toEqual(snapA)
      expect(snapshotTree(storeB)).toEqual(snapB)

      // A leftover stale extra link bypasses the fast path and is cleaned up on the next pass.
      symlinkSync(join(storeA, 'extra-a'), join(account, 'extra-a'), 'junction')
      expect(
        await shareCodexAccountHistory({
          accountHome: account,
          storeHome: storeC,
          sqliteHome: storeC,
          indexPendingDir: pending,
          platform,
          onWarning: (error) => warnings.push(error)
        })
      ).toBe('shared')
      expect(existsSync(join(account, 'extra-a'))).toBe(false)
      expect(snapshotTree(storeA)).toEqual(snapA)
    }
  )

  it('removes stale links to A and B when unsharing given C, leaving A, B, and C byte-identical', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-history-unshare-switch-')))
    roots.push(root)
    const storeA = join(root, 'store-a')
    const storeB = join(root, 'store-b')
    const storeC = join(root, 'store-c')
    const account = join(root, 'account')
    const warnings: unknown[] = []

    for (const [store, tag] of [
      [storeA, 'A'],
      [storeB, 'B'],
      [storeC, 'C']
    ] as const) {
      for (const dir of [
        'thread-writer-locks',
        'sessions',
        'archived_sessions',
        'rollout-migrations'
      ]) {
        mkdirSync(join(store, dir), { recursive: true })
      }
      writeFileSync(join(store, 'sessions', `${tag}.jsonl`), `${tag}\n`)
    }
    const snapA = snapshotTree(storeA)
    const snapB = snapshotTree(storeB)
    const snapC = snapshotTree(storeC)

    mkdirSync(account, { recursive: true })
    writeFileSync(join(account, 'state_5.sqlite'), 'shared index')
    writeFileSync(
      join(account, 'config.toml'),
      `sqlite_home = ${JSON.stringify(storeA)} # orca: Codex history shared across accounts\n`
    )
    symlinkSync(
      join(storeA, 'thread-writer-locks'),
      join(account, 'thread-writer-locks'),
      'junction'
    )
    symlinkSync(join(storeA, 'sessions'), join(account, 'sessions'), 'junction')
    symlinkSync(join(storeB, 'archived_sessions'), join(account, 'archived_sessions'), 'junction')
    symlinkSync(join(storeC, 'rollout-migrations'), join(account, 'rollout-migrations'), 'junction')

    expect(
      await unshareCodexAccountHistory({
        accountHome: account,
        storeHome: storeC,
        onWarning: (error) => warnings.push(error)
      })
    ).toBe(true)

    expect(warnings).toEqual([])
    expect(existsSync(join(account, 'thread-writer-locks'))).toBe(false)
    expect(existsSync(join(account, 'sessions'))).toBe(false)
    expect(existsSync(join(account, 'archived_sessions'))).toBe(false)
    expect(lstatSync(join(account, 'rollout-migrations')).isSymbolicLink()).toBe(false)
    expect(readdirSync(join(account, 'rollout-migrations'))).toEqual([])
    expect(readFileSync(join(account, 'config.toml'), 'utf8')).toBe('')
    expect(existsSync(join(account, 'state_5.sqlite'))).toBe(false)
    const [held] = readdirSync(join(account, '.orca-pre-share-db'))
    expect(readFileSync(join(account, '.orca-pre-share-db', held, 'state_5.sqlite'), 'utf8')).toBe(
      'shared index'
    )
    expect(snapshotTree(storeA)).toEqual(snapA)
    expect(snapshotTree(storeB)).toEqual(snapB)
    expect(snapshotTree(storeC)).toEqual(snapC)
  })
})
