import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shareCodexAccountHistory, unshareCodexAccountHistory } from './codex-account-history-links'
import { holdThreadLock } from './codex-thread-lock-test-holder'

// Stands in for a Windows session that refuses junctions (error 448), such as one started over SSH.
const junctions = vi.hoisted((): { refused: RegExp | null } => ({ refused: null }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>()
  const refuseLinks =
    <Rest extends unknown[], Result>(follow: (path: string, ...rest: Rest) => Promise<Result>) =>
    async (path: string, ...rest: Rest): Promise<Result> => {
      if (junctions.refused?.test(path) && (await real.lstat(path)).isSymbolicLink()) {
        throw Object.assign(new Error(`UNKNOWN: unknown error, stat '${path}'`), {
          code: 'UNKNOWN'
        })
      }
      return follow(path, ...rest)
    }
  return { ...real, stat: refuseLinks(real.stat), realpath: refuseLinks(real.realpath) }
})

const ROLLOUT = 'rollout-2026-11-14T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.jsonl'
const LOCK = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.lock'
const LINKED = ['archived_sessions', 'rollout-migrations', 'sessions', 'thread-writer-locks']
const roots: string[] = []

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-refused-junctions-')))
  roots.push(root)
  const store = join(root, 'store')
  const account = join(root, 'account')
  mkdirSync(join(store, 'thread-writer-locks'), { recursive: true })
  mkdirSync(join(account, 'sessions'), { recursive: true })
  writeFileSync(join(account, '.orca-managed-home'), 'account-1\n')
  writeFileSync(join(account, 'sessions', ROLLOUT), 'account history\n')
  writeFileSync(join(account, 'state_5.sqlite'), 'index')
  const homes = { accountHome: account, storeHome: store, onWarning: () => {} }
  return {
    store,
    account,
    share: () =>
      shareCodexAccountHistory({
        ...homes,
        sqliteHome: store,
        indexPendingDir: join(root, 'index-pending'),
        platform: 'win32'
      }),
    unshare: () => unshareCodexAccountHistory({ ...homes, platform: 'win32' })
  }
}

// The store's AGENTS.md is itself a link, as when the user keeps it in a dotfiles folder.
function linkAgentsFile(f: { store: string; account: string }): void {
  const dotfile = join(f.store, '..', 'dotfiles-AGENTS.md')
  writeFileSync(dotfile, 'instructions\n')
  symlinkSync(dotfile, join(f.store, 'AGENTS.md'), 'file')
  symlinkSync(join(f.store, 'AGENTS.md'), join(f.account, 'AGENTS.md'), 'file')
}

const links = (home: string): string[] =>
  readdirSync(home)
    .filter((name) => lstatSync(join(home, name)).isSymbolicLink())
    .sort()

afterEach(() => {
  junctions.refused = null
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('Codex account history where junctions are refused', () => {
  it('replaces a refused lock folder link and keeps the history and databases it never shared', async () => {
    const f = fixture()
    symlinkSync(
      join(f.store, 'thread-writer-locks'),
      join(f.account, 'thread-writer-locks'),
      'junction'
    )
    symlinkSync(join(f.store, '..'), join(f.account, 'my-link'), 'junction')
    junctions.refused = /./

    expect(await f.share()).toBe('private')

    expect(links(f.account)).toEqual(['my-link'])
    expect(lstatSync(join(f.account, 'thread-writer-locks')).isDirectory()).toBe(true)
    expect(readFileSync(join(f.account, 'sessions', ROLLOUT), 'utf8')).toBe('account history\n')
    expect(readFileSync(join(f.account, 'state_5.sqlite'), 'utf8')).toBe('index')
  })

  it('keeps the lock folder link while a session that can follow it writes a conversation of this home', async () => {
    const f = fixture()
    const locks = join(f.store, 'thread-writer-locks')
    symlinkSync(locks, join(f.account, 'thread-writer-locks'), 'junction')
    junctions.refused = /./
    const release = await holdThreadLock(join(locks, LOCK))
    try {
      expect(await f.share()).toBe('busy')
      expect(await f.unshare()).toBe(false)
      expect(links(f.account)).toEqual(['thread-writer-locks'])
    } finally {
      await release()
    }

    expect(await f.share()).toBe('private')
    expect(links(f.account)).toEqual([])
  })

  it.each([/./, /junction-probe|thread-writer-locks/])(
    'leaves a home another session linked alone when links match %s',
    async (refused) => {
      const f = fixture()
      expect(await f.share()).toBe('shared')
      const config = readFileSync(join(f.account, 'config.toml'), 'utf8')
      const lock = join('thread-writer-locks', LOCK)
      const release = await holdThreadLock(join(f.account, lock))
      try {
        junctions.refused = refused

        await expect(f.share()).rejects.toMatchObject({ code: 'UNKNOWN' })

        expect(links(f.account)).toEqual(LINKED)
        expect(readFileSync(join(f.account, 'config.toml'), 'utf8')).toBe(config)
        const [mine, theirs] = [f.account, f.store].map((home) => statSync(join(home, lock)))
        expect(mine.ino).toBe(theirs.ino)
      } finally {
        await release()
      }
    }
  )

  it('turns a linked home private once no writer holds a lock, and links it again later', async () => {
    const f = fixture()
    expect(await f.share()).toBe('shared')
    const release = await holdThreadLock(join(f.account, 'thread-writer-locks', LOCK))
    try {
      junctions.refused = /./
      expect(await f.unshare()).toBe(false)
      expect(links(f.account)).toEqual(['thread-writer-locks'])
      // Nothing in the home shows any more which conversation the writer reached through it.
      expect(await f.unshare()).toBe(false)
      expect(links(f.account)).toEqual(['thread-writer-locks'])
    } finally {
      await release()
    }

    expect(await f.unshare()).toBe(true)

    expect(links(f.account)).toEqual([])
    expect(readdirSync(join(f.account, 'sessions'))).toEqual([])
    expect(readFileSync(join(f.account, 'config.toml'), 'utf8')).toBe('')
    expect(existsSync(join(f.account, 'state_5.sqlite'))).toBe(false)
    expect(readFileSync(join(f.store, 'sessions', ROLLOUT), 'utf8')).toBe('account history\n')

    junctions.refused = null
    expect(await f.share()).toBe('shared')
    expect(links(f.account)).toEqual(LINKED)
  })

  // Windows only grants file-symlink creation to privileged users.
  it.skipIf(process.platform === 'win32')(
    'keeps a linked file when a home with only the lock folder linked goes private',
    async () => {
      const f = fixture()
      symlinkSync(
        join(f.store, 'thread-writer-locks'),
        join(f.account, 'thread-writer-locks'),
        'junction'
      )
      linkAgentsFile(f)
      junctions.refused = /./

      expect(await f.share()).toBe('private')

      expect(links(f.account)).toEqual(['AGENTS.md'])
    }
  )

  it.skipIf(process.platform === 'win32')(
    'keeps a linked file when sharing is turned off for a linked home',
    async () => {
      const f = fixture()
      linkAgentsFile(f)
      expect(await f.share()).toBe('shared')
      junctions.refused = /./

      expect(await f.unshare()).toBe(true)

      expect(links(f.account)).toEqual(['AGENTS.md'])
    }
  )

  it('leaves a linked home alone when the store keeps its history behind refused links', async () => {
    const f = fixture()
    for (const name of ['sessions', 'archived_sessions']) {
      const elsewhere = join(f.store, '..', `other-drive-${name}`)
      mkdirSync(elsewhere)
      symlinkSync(elsewhere, join(f.store, name), 'junction')
    }
    expect(await f.share()).toBe('shared')
    junctions.refused = /./

    await expect(f.share()).rejects.toMatchObject({ code: 'UNKNOWN' })

    expect(links(f.account)).toEqual(LINKED)
  })
})
