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
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shareCodexAccountHistory, unshareCodexAccountHistory } from './codex-account-history-links'
import { historyStoreGuard } from './codex-history-store-state'
import { startCodexThreadLockProbe } from './codex-thread-writer-locks'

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
  const share = (assertStoreCurrent?: () => Promise<void>) =>
    shareCodexAccountHistory({
      assertStoreCurrent,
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
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('shareCodexAccountHistory', () => {
  it('admits an unrelated store writer but refuses a writer in the private account', async () => {
    const { account, store, share } = fixture()
    const lock = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c.lock'
    vi.stubEnv('CODEX_HOME', store)
    const { assertCurrent } = historyStoreGuard(store)
    for (const home of [account, store]) {
      const folder = join(home, 'thread-writer-locks')
      mkdirSync(folder)
      writeFileSync(join(folder, lock), '')
    }
    const releaseAccount = await holdThreadLock(join(account, 'thread-writer-locks', lock))
    try {
      expect(await share(assertCurrent)).toBe('busy')
      expect(lstatSync(join(account, 'sessions')).isDirectory()).toBe(true)
    } finally {
      await releaseAccount()
    }
    const releaseStore = await holdThreadLock(join(store, 'thread-writer-locks', lock))
    try {
      expect(await share(assertCurrent)).toBe('shared')
      expect(realpathSync(join(account, 'sessions'))).toBe(join(store, 'sessions'))
    } finally {
      await releaseStore()
    }
  })

  it('restores only the unfinished directory after a store switch during the second merge', async () => {
    const { account, store, pending, share } = fixture()
    const archived = join(account, 'archived_sessions')
    const next = `${store}-next`
    mkdirSync(next)
    mkdirSync(archived)
    writeFileSync(join(account, 'sessions', DAY, ROLLOUT), 'active')
    writeFileSync(join(archived, OTHER), 'private')
    vi.stubEnv('CODEX_HOME', store)
    const guard = historyStoreGuard(store)
    await expect(
      share(async () => {
        if (existsSync(join(pending, OTHER))) {
          vi.stubEnv('CODEX_HOME', next)
        }
        await guard.assertCurrent()
      })
    ).rejects.toThrow('selected Codex history store changed')
    expect(realpathSync(join(account, 'sessions'))).toBe(join(store, 'sessions'))
    expect(readFileSync(join(store, 'sessions', DAY, ROLLOUT), 'utf8')).toBe('active')
    expect(lstatSync(archived).isDirectory()).toBe(true)
    expect(readFileSync(join(archived, OTHER), 'utf8')).toBe('private')
    expect(existsSync(`${archived}.orca-profile-merge`)).toBe(false)
    expect(existsSync(join(store, 'archived_sessions', OTHER))).toBe(false)
    expect(readdirSync(next)).toEqual([])
  })

  it('retracts both history links under writer coordination if publication loses the store', async () => {
    const { account, store, pending } = fixture()
    const alias = `${store}-selected`
    const next = `${store}-next`
    const archived = join(account, 'archived_sessions')
    mkdirSync(next)
    symlinkSync(store, alias, 'junction')
    vi.stubEnv('CODEX_HOME', alias)
    mkdirSync(archived)
    writeFileSync(join(account, 'sessions', DAY, ROLLOUT), 'active')
    writeFileSync(join(archived, ROLLOUT), 'private')
    const guard = historyStoreGuard(store)
    let blocked = false
    const result = shareCodexAccountHistory({
      accountHome: account,
      storeHome: store,
      indexPendingDir: pending,
      sqliteHome: store,
      platform: process.platform,
      assertStoreCurrent: async () => {
        if (existsSync(archived) && lstatSync(archived).isSymbolicLink()) {
          const probe = await startCodexThreadLockProbe(
            [join(account, 'thread-writer-locks')],
            false
          )
          blocked = probe?.answer === 'unknown'
          rmSync(alias)
          symlinkSync(next, alias, 'junction')
        }
        await guard.assertCurrent()
      },
      onWarning: () => {}
    })
    await expect(result).rejects.toThrow('selected Codex history store changed')
    expect(blocked).toBe(true)
    expect(lstatSync(join(account, 'sessions')).isDirectory()).toBe(true)
    expect(readFileSync(join(account, 'sessions', DAY, ROLLOUT), 'utf8')).toBe('active')
    expect(existsSync(join(store, 'sessions', DAY, ROLLOUT))).toBe(false)
    expect(lstatSync(archived).isDirectory()).toBe(true)
    expect(readFileSync(join(archived, ROLLOUT), 'utf8')).toBe('private')
    expect(existsSync(join(store, 'archived_sessions', ROLLOUT))).toBe(false)
  })

  it('restores the private directory if the selected store changes during the swap', async () => {
    const { account, store, pending } = fixture()
    const sessions = join(account, 'sessions')
    writeFileSync(join(sessions, DAY, ROLLOUT), 'private')
    const result = shareCodexAccountHistory({
      accountHome: account,
      storeHome: store,
      indexPendingDir: pending,
      sqliteHome: store,
      platform: process.platform,
      assertStoreCurrent: async () => {
        if (existsSync(`${sessions}.orca-profile-merge`)) {
          throw new Error('store changed')
        }
      },
      onWarning: () => {}
    })
    await expect(result).resolves.toBe('private')
    expect(lstatSync(sessions).isDirectory()).toBe(true)
    expect(readFileSync(join(sessions, DAY, ROLLOUT), 'utf8')).toBe('private')
    expect(existsSync(join(store, 'sessions', DAY, ROLLOUT))).toBe(false)
  })

  it('detaches the recorded store on switch and on unshare without moving its conversations', async () => {
    const { account, store, pending, share, unshare } = fixture()
    const next = `${store}-next`
    writeFileSync(join(store, 'sessions', DAY, ROLLOUT), 'original')
    expect(await share()).toBe('shared')
    expect(
      await shareCodexAccountHistory({
        accountHome: account,
        storeHome: next,
        sqliteHome: next,
        indexPendingDir: pending,
        platform: process.platform,
        onWarning: (error) => {
          throw error
        }
      })
    ).toBe('shared')
    expect(realpathSync(join(account, 'sessions'))).toBe(join(next, 'sessions'))
    expect(existsSync(join(next, 'sessions', DAY, ROLLOUT))).toBe(false)
    expect(readFileSync(join(store, 'sessions', DAY, ROLLOUT), 'utf8')).toBe('original')
    expect(await unshare()).toBe(true)
    expect(lstatSync(join(account, 'sessions')).isSymbolicLink()).toBe(false)
    expect(lstatSync(join(account, 'archived_sessions')).isSymbolicLink()).toBe(false)
  })

  it('detaches accessible history even when it cannot verify the prior store', async () => {
    const { account, share, unshare, warnings } = fixture()
    expect(await share()).toBe('shared')
    const manifest = join(account, '.orca-history-cleanup.json')
    rmSync(manifest)
    mkdirSync(manifest)
    expect(await unshare()).toBe(false)
    expect(warnings.length).toBeGreaterThan(0)
    expect(lstatSync(join(account, 'sessions')).isSymbolicLink()).toBe(false)
    expect(lstatSync(join(account, 'archived_sessions')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(account, 'config.toml'), 'utf8')).not.toContain('sqlite_home')
  })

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
  it('preserves the original store and pending detachment when a prior-store pass fails', async () => {
    const { account, store, share, warnings } = fixture()
    expect(await share()).toBe('shared')
    const pending = join(account, '.orca-unshare-pending')
    mkdirSync(pending)
    const unshareNext = () =>
      unshareCodexAccountHistory({
        accountHome: account,
        storeHome: `${store}-next`,
        onWarning: (error) => warnings.push(error)
      })
    expect(await unshareNext()).toBe(false)
    expect(existsSync(pending)).toBe(true)
    expect(
      JSON.parse(readFileSync(join(account, '.orca-history-cleanup.json'), 'utf8')).storeHome
    ).toBe(store)
    rmSync(pending, { recursive: true })
    expect(await unshareNext()).toBe(true)
    expect(lstatSync(join(account, 'sessions')).isSymbolicLink()).toBe(false)
    expect(lstatSync(join(account, 'archived_sessions')).isSymbolicLink()).toBe(false)
  })

  it('does not settle unknown old-store links as private after an interrupted sharing pass', async () => {
    const { account, store, share, unshare, warnings } = fixture()
    expect(await share()).toBe('shared')
    rmSync(join(account, '.orca-history-cleanup.json'))
    expect(
      await unshareCodexAccountHistory({
        accountHome: account,
        storeHome: `${store}-next`,
        onWarning: (error) => warnings.push(error)
      })
    ).toBe(false)
    expect(lstatSync(join(account, 'sessions')).isSymbolicLink()).toBe(true)
    expect(realpathSync(join(account, 'sessions'))).toBe(join(store, 'sessions'))
    expect(warnings.length).toBeGreaterThan(0)
    expect(await unshare()).toBe(true)
    expect(lstatSync(join(account, 'sessions')).isSymbolicLink()).toBe(false)
  })

  it('records store ownership before history links can be published', async () => {
    const { account, store, share, warnings } = fixture()
    mkdirSync(join(store, 'thread-writer-locks'))
    symlinkSync(
      join(store, 'thread-writer-locks'),
      join(account, 'thread-writer-locks'),
      'junction'
    )
    mkdirSync(join(account, '.orca-history-cleanup.json'))
    await expect(share()).rejects.toThrow()
    expect(lstatSync(join(account, 'sessions')).isSymbolicLink()).toBe(false)
    expect(existsSync(join(account, 'archived_sessions'))).toBe(false)
    writeFileSync(join(account, 'sessions', DAY, ROLLOUT), 'private after refusal')
    expect(existsSync(join(store, 'sessions', DAY, ROLLOUT))).toBe(false)
    rmSync(join(account, '.orca-history-cleanup.json'), { recursive: true })
    expect(await share()).toBe('shared')
    expect(warnings).toEqual([])
    expect(
      await unshareCodexAccountHistory({
        accountHome: account,
        storeHome: `${store}-next`,
        onWarning: (error) => warnings.push(error)
      })
    ).toBe(true)
    expect(lstatSync(join(account, 'sessions')).isSymbolicLink()).toBe(false)
  })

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
})
