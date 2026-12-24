import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shareCodexAccountHistory, unshareCodexAccountHistory } from './codex-account-history-links'

// Stands in for a Windows session that refuses junctions (error 448), such as one started over SSH.
const junctions = vi.hoisted(() => ({ refused: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>()
  const refuseLinks =
    <Rest extends unknown[], Result>(follow: (path: string, ...rest: Rest) => Promise<Result>) =>
    async (path: string, ...rest: Rest): Promise<Result> => {
      if (junctions.refused && (await real.lstat(path)).isSymbolicLink()) {
        throw Object.assign(new Error(`UNKNOWN: unknown error, stat '${path}'`), {
          code: 'UNKNOWN'
        })
      }
      return follow(path, ...rest)
    }
  return { ...real, stat: refuseLinks(real.stat), realpath: refuseLinks(real.realpath) }
})

const ROLLOUT = 'rollout-2026-11-14T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.jsonl'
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

const links = (home: string): string[] =>
  readdirSync(home)
    .filter((name) => lstatSync(join(home, name)).isSymbolicLink())
    .sort()

afterEach(() => {
  junctions.refused = false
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
    junctions.refused = true

    expect(await f.share()).toBe('private')

    expect(links(f.account)).toEqual([])
    expect(lstatSync(join(f.account, 'thread-writer-locks')).isDirectory()).toBe(true)
    expect(readFileSync(join(f.account, 'sessions', ROLLOUT), 'utf8')).toBe('account history\n')
    expect(readFileSync(join(f.account, 'state_5.sqlite'), 'utf8')).toBe('index')
  })

  it.each(['share', 'unshare'] as const)(
    'turns a linked home private on %s without touching the store, and links it again later',
    async (pass) => {
      const f = fixture()
      expect(await f.share()).toBe('shared')
      expect(links(f.account)).toEqual(LINKED)
      junctions.refused = true

      expect(await f[pass]()).toBe(pass === 'share' ? 'private' : true)

      expect(links(f.account)).toEqual([])
      expect(readdirSync(join(f.account, 'sessions'))).toEqual([])
      expect(readFileSync(join(f.account, 'config.toml'), 'utf8')).toBe('')
      expect(existsSync(join(f.account, 'state_5.sqlite'))).toBe(false)
      expect(readFileSync(join(f.store, 'sessions', ROLLOUT), 'utf8')).toBe('account history\n')

      junctions.refused = false
      expect(await f.share()).toBe('shared')
      expect(links(f.account)).toEqual(LINKED)
    }
  )
})
