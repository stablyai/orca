import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shareCodexAccountHistory } from './codex-account-history-links'
import * as lockHelpers from './codex-thread-writer-locks'
import {
  SETTLED_CONFLICTS_FILE,
  SETTLED_CONFLICTS_MAX_RECHECK_MS
} from './codex-account-history-settled-conflicts'

const DAY = join('2026', '11', '14')
const ROLLOUT = 'rollout-2026-11-14T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.jsonl'

const roots: string[] = []

function makeFixture(platform?: NodeJS.Platform) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-history-fastpath-')))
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
  return { store, account, pending, warnings, share }
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('shareCodexAccountHistory fast-path', () => {
  it('skips lock probes and the manifest rewrite on a repeat pass, counting again once anything else wrote it', async () => {
    const f = makeFixture()
    expect(await f.share()).toBe('shared')

    const manifestPath = join(f.account, '.orca-history-cleanup.json')
    expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toMatchObject({ sharedPasses: 1 })
    const written = lstatSync(manifestPath, { bigint: true })

    const holdsSpy = vi.spyOn(lockHelpers, 'holdsThreadLock')
    const moveSpy = vi.spyOn(lockHelpers, 'moveIdleThreadLockFolder')

    expect(await f.share()).toBe('shared')

    expect(holdsSpy).not.toHaveBeenCalled()
    expect(moveSpy).not.toHaveBeenCalled()
    expect(lstatSync(manifestPath, { bigint: true }).mtimeNs).toBe(written.mtimeNs)

    // Another writer (an unshare, an older build) reset the streak: the next pass counts again.
    const reset = { ...JSON.parse(readFileSync(manifestPath, 'utf8')), sharedPasses: 0 }
    writeFileSync(`${manifestPath}.reset`, JSON.stringify({ ...reset, lastSharedAt: null }))
    renameSync(`${manifestPath}.reset`, manifestPath)
    expect(await f.share()).toBe('shared')
    expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toMatchObject({ sharedPasses: 1 })
  })

  it('falls through to heal pending merge directories, unlinked folders, and stale config.toml', async () => {
    const f = makeFixture()
    expect(await f.share()).toBe('shared')

    // Case 1: pending .orca-profile-merge folder appears -> heals and moves rollout to store.
    const mergeDay = join(f.account, 'sessions.orca-profile-merge', DAY)
    mkdirSync(mergeDay, { recursive: true })
    writeFileSync(join(mergeDay, ROLLOUT), 'pending rollout\n')
    expect(await f.share()).toBe('shared')
    expect(readFileSync(join(f.store, 'sessions', DAY, ROLLOUT), 'utf8')).toBe('pending rollout\n')
    expect(readdirSync(f.pending)).toEqual([ROLLOUT])

    // Case 2: config.toml loses sqlite_home -> rewritten on next pass.
    writeFileSync(join(f.account, 'config.toml'), 'model = "gpt-5"\n')
    expect(await f.share()).toBe('shared')
    expect(readFileSync(join(f.account, 'config.toml'), 'utf8')).toContain(
      `sqlite_home = ${JSON.stringify(f.store)}`
    )

    // Case 3: new shared directory created in store -> linked into account on next pass.
    mkdirSync(join(f.store, 'history-extras'), { recursive: true })
    writeFileSync(join(f.store, 'history-extras', 'note.md'), 'shared\n')
    expect(await f.share()).toBe('shared')
    expect(lstatSync(join(f.account, 'history-extras')).isSymbolicLink()).toBe(true)
    expect(realpathSync(join(f.account, 'history-extras'))).toBe(join(f.store, 'history-extras'))

    // Case 4: stale memories link from an older build bypasses the fast path, migrates home, and returns to fast path.
    mkdirSync(join(f.store, 'memories'), { recursive: true })
    writeFileSync(join(f.store, 'memories', 'MEMORY.md'), 'store memory\n')
    symlinkSync(join(f.store, 'memories'), join(f.account, 'memories'), 'junction')
    expect(await f.share()).toBe('shared')
    expect(lstatSync(join(f.account, 'memories')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(f.account, 'memories', 'MEMORY.md'), 'utf8')).toBe('store memory\n')
    expect(existsSync(join(f.account, '.orca-memories-migration'))).toBe(false)

    const keepsSpy = vi.spyOn(lockHelpers, 'keepsThreadLock')
    expect(await f.share()).toBe('shared')
    expect(keepsSpy).not.toHaveBeenCalled()
  })

  it('does not bypass when archived_sessions or thread-writer-locks are not linked to storeHome', async () => {
    const f = makeFixture()
    expect(await f.share()).toBe('shared')

    // Replace archived_sessions symlink with a real directory holding a rollout.
    rmSync(join(f.account, 'archived_sessions'))
    mkdirSync(join(f.account, 'archived_sessions', DAY), { recursive: true })
    writeFileSync(join(f.account, 'archived_sessions', DAY, ROLLOUT), 'archived\n')

    expect(await f.share()).toBe('shared')
    expect(lstatSync(join(f.account, 'archived_sessions')).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(f.store, 'archived_sessions', DAY, ROLLOUT), 'utf8')).toBe(
      'archived\n'
    )
  })

  it('bypasses the fast path while unsharing is pending or a win32 home is not yet marked linked', async () => {
    const f = makeFixture()
    expect(await f.share()).toBe('shared')

    const keepsSpy = vi.spyOn(lockHelpers, 'keepsThreadLock')
    writeFileSync(join(f.account, '.orca-unshare-pending'), '')
    expect(await f.share()).toBe('shared')
    expect(keepsSpy).toHaveBeenCalled()

    rmSync(join(f.account, '.orca-unshare-pending'))

    // On win32, an unlinked .orca-managed-home marker must not hit the fast-path; once linked, repeat pass does.
    const win = makeFixture('win32')
    writeFileSync(join(win.account, '.orca-managed-home'), 'account-1\n')
    expect(await win.share()).toBe('shared')
    expect(lstatSync(join(win.account, '.orca-managed-home-linked')).isFile()).toBe(true)

    keepsSpy.mockClear()
    expect(await win.share()).toBe('shared')
    expect(keepsSpy).not.toHaveBeenCalled()

    // Missing .orca-history-cleanup.json must not take the fast path; it recreates the manifest.
    rmSync(join(f.account, '.orca-history-cleanup.json'))
    expect(await f.share()).toBe('shared')
    expect(lstatSync(join(f.account, '.orca-history-cleanup.json')).isFile()).toBe(true)
  })

  it('skips walking kept conflicts until the recheck, then shares what the store no longer holds', async () => {
    const f = makeFixture()
    writeFileSync(join(f.store, 'sessions', DAY, ROLLOUT), 'store copy\n')
    writeFileSync(join(f.account, 'sessions', DAY, ROLLOUT), 'account copy\n')
    expect(await f.share()).toBe('shared')
    const kept = join(f.account, 'sessions.orca-profile-merge', DAY, ROLLOUT)
    expect(readFileSync(kept, 'utf8')).toBe('account copy\n')
    expect(existsSync(join(f.account, SETTLED_CONFLICTS_FILE))).toBe(true)

    const keepsSpy = vi.spyOn(lockHelpers, 'keepsThreadLock')
    rmSync(join(f.store, 'sessions', DAY, ROLLOUT))
    expect(await f.share()).toBe('shared')
    expect(keepsSpy).not.toHaveBeenCalled()
    expect(readFileSync(kept, 'utf8')).toBe('account copy\n')

    const settledAt = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(settledAt + SETTLED_CONFLICTS_MAX_RECHECK_MS + 1)
    expect(await f.share()).toBe('shared')
    expect(keepsSpy).toHaveBeenCalled()
    expect(readFileSync(join(f.store, 'sessions', DAY, ROLLOUT), 'utf8')).toBe('account copy\n')
    expect(existsSync(join(f.account, 'sessions.orca-profile-merge'))).toBe(false)
    expect(existsSync(join(f.account, SETTLED_CONFLICTS_FILE))).toBe(false)
  })

  it('forgets settled conflicts before a pass that stops short, so it never vouches for its leftovers', async () => {
    const f = makeFixture()
    writeFileSync(join(f.store, 'sessions', DAY, ROLLOUT), 'store copy\n')
    writeFileSync(join(f.account, 'sessions', DAY, ROLLOUT), 'account copy\n')
    expect(await f.share()).toBe('shared')
    expect(existsSync(join(f.account, SETTLED_CONFLICTS_FILE))).toBe(true)

    rmSync(join(f.account, 'archived_sessions'))
    mkdirSync(join(f.account, 'archived_sessions'))
    vi.spyOn(lockHelpers, 'keepsThreadLock').mockResolvedValue(true)
    vi.spyOn(lockHelpers, 'holdsThreadLock').mockResolvedValue(true)
    expect(await f.share()).toBe('busy')
    expect(existsSync(join(f.account, SETTLED_CONFLICTS_FILE))).toBe(false)
  })

  it('stays on the fast path when a shared store folder is itself a symlink', async () => {
    const f = makeFixture()
    const external = join(f.store, '..', 'dotfiles-snapshots')
    mkdirSync(external, { recursive: true })
    writeFileSync(join(external, 'snap.txt'), 'from dotfiles\n')
    symlinkSync(external, join(f.store, 'shell_snapshots'), 'junction')
    mkdirSync(join(f.account, 'shell_snapshots'), { recursive: true })

    expect(await f.share()).toBe('shared')
    expect(realpathSync(join(f.account, 'shell_snapshots'))).toBe(external)

    const keepsSpy = vi.spyOn(lockHelpers, 'keepsThreadLock')
    expect(await f.share()).toBe('shared')
    expect(keepsSpy).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32')(
    'leaves looping and unreadable non-store links alone without breaking the fast path or marking passes incomplete',
    async () => {
      const f = makeFixture()
      symlinkSync('loop', join(f.account, 'loop'))
      const restricted = join(f.store, '..', 'restricted')
      mkdirSync(restricted, { recursive: true })
      writeFileSync(join(restricted, 'AGENTS.md'), 'secret\n')
      symlinkSync(join(restricted, 'AGENTS.md'), join(f.account, 'AGENTS.md'))
      chmodSync(restricted, 0o000)

      try {
        expect(await f.share()).toBe('shared')
        expect(f.warnings).toEqual([])
        expect(lstatSync(join(f.account, 'loop')).isSymbolicLink()).toBe(true)
        expect(lstatSync(join(f.account, 'AGENTS.md')).isSymbolicLink()).toBe(true)

        const keepsSpy = vi.spyOn(lockHelpers, 'keepsThreadLock')
        expect(await f.share()).toBe('shared')
        expect(f.warnings).toEqual([])
        expect(keepsSpy).not.toHaveBeenCalled()
      } finally {
        chmodSync(restricted, 0o700)
      }
    }
  )
})
