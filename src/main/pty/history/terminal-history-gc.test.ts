import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'

const { removeHostTreeMock } = vi.hoisted(() => ({
  removeHostTreeMock: vi.fn<(dir: string) => Promise<void>>()
}))

// The stub must delete tombstones: reporting success while leaving them on disk loops the drain.
vi.mock('../../filesystem/host-tree-removal', () => ({
  removeHostTree: removeHostTreeMock
}))

vi.mock('../../wsl/history/wsl-fish-history-cleanup', () => ({
  deleteWslFishHistoryFile: async (_distro: string, session: string) => {
    rmSync(join(userDataDir, session))
    return 'deleted'
  }
}))

import * as eventLoopYield from '../../../shared/concurrency/event-loop-yield'
import {
  cancelPendingHistoryTreeRemovalRetries,
  flushPendingWorktreeHistoryDeletions
} from './terminal-history-deletion'
import {
  cancelHistoryGc,
  runHistoryGc,
  scheduleHistoryGc,
  type HistoryGcOwners
} from './terminal-history-gc'
import { getKnownWorktreeIdsForHistoryGc } from './history-gc-worktree-ids'
import { hashWorktreeId } from './terminal-history-id'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'

const GC_MIN_AGE_MS = 5 * 60 * 1000
const PENDING_DELETE_DIR_NAME = '.pending-delete'
const LIVE_WORKTREE_ID = 'repo-1::/path/live-wt'
const DEAD_WORKTREE_ID = 'repo-1::/path/dead-wt'

let userDataDir: string
let historyRoot: string
let originalXdgDataHome: string | undefined

function seedDir(name: string, files: Record<string, string>): string {
  const dir = join(historyRoot, name)
  mkdirSync(dir, { recursive: true })
  for (const [file, contents] of Object.entries(files)) {
    writeFileSync(join(dir, file), contents)
  }
  return dir
}

function meta(worktreeId: string | undefined, ageMs: number | null): string {
  return JSON.stringify({
    ...(worktreeId === undefined ? {} : { worktreeId }),
    ...(ageMs === null ? {} : { createdAt: new Date(Date.now() - ageMs).toISOString() })
  })
}

const OLD = GC_MIN_AGE_MS * 2

function seedDecisionMatrix(): void {
  seedDir('live-old', { 'meta.json': meta(LIVE_WORKTREE_ID, OLD), zsh_history: 'a' })
  seedDir('live-young', { 'meta.json': meta(LIVE_WORKTREE_ID, 0) })
  seedDir('orphan-old', { 'meta.json': meta(DEAD_WORKTREE_ID, OLD), zsh_history: 'b' })
  seedDir('orphan-no-createdat', { 'meta.json': meta(DEAD_WORKTREE_ID, null) })
  seedDir('orphan-unparseable-createdat', {
    'meta.json': JSON.stringify({ worktreeId: DEAD_WORKTREE_ID, createdAt: 'not-a-date' })
  })
  seedDir('orphan-young', { 'meta.json': meta(DEAD_WORKTREE_ID, 1_000) })
  seedDir('no-meta', { zsh_history: 'c' })
  seedDir('malformed-meta', { 'meta.json': '{ this is not json' })
  seedDir('truncated-meta', { 'meta.json': `{"worktreeId":"${DEAD_WORKTREE_ID}` })
  seedDir('empty-meta', { 'meta.json': '{}' })
  seedDir('array-meta', { 'meta.json': `["${DEAD_WORKTREE_ID}"]` })
  seedDir('null-meta', { 'meta.json': 'null' })
  seedDir('no-worktree-id', { 'meta.json': meta(undefined, OLD) })
  seedDir('oversize-meta', {
    'meta.json': JSON.stringify({
      worktreeId: DEAD_WORKTREE_ID,
      createdAt: new Date(Date.now() - OLD).toISOString(),
      pad: 'x'.repeat(64 * 1024)
    })
  })
  // stat succeeds on a directory, but reading it as meta.json fails.
  mkdirSync(join(historyRoot, 'meta-is-a-dir', 'meta.json'), { recursive: true })
  seedDir('empty-dir', {})
  writeFileSync(join(historyRoot, 'stray-file'), 'x')
  mkdirSync(join(historyRoot, PENDING_DELETE_DIR_NAME), { recursive: true })
}

function seedBulk(count: number, orphanEvery: number): void {
  for (let i = 0; i < count; i++) {
    const orphan = i % orphanEvery === 0
    seedDir(`bulk-${i}`, {
      'meta.json': meta(orphan ? `${DEAD_WORKTREE_ID}-${i}` : LIVE_WORKTREE_ID, OLD),
      zsh_history: `entry-${i}`,
      bash_history: `entry-${i}`
    })
  }
}

function survivingDirs(): Set<string> {
  return new Set(
    readdirSync(historyRoot).filter(
      (entry) =>
        entry !== PENDING_DELETE_DIR_NAME && statSync(join(historyRoot, entry)).isDirectory()
    )
  )
}

function knownOwners(
  otherProfileIds: string[]
): ReturnType<typeof getKnownWorktreeIdsForHistoryGc> {
  return getKnownWorktreeIdsForHistoryGc(
    {
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [],
      getRepos: () => [],
      getWorkspaceSession: () => {
        throw new Error('no saved sessions')
      },
      getWorkspaceSessionHostIds: () => []
    },
    () => ({ ids: new Set(otherProfileIds), repoIds: new Set(), unreadableProfiles: 0 })
  )
}

beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'orca-history-gc-'))
  historyRoot = join(userDataDir, 'terminal-history')
  mkdirSync(historyRoot, { recursive: true })
  installFakeAppEnvironment({ getPath: () => userDataDir })
  // Isolate fish data so the sweep cannot delete the developer's own history.
  originalXdgDataHome = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = userDataDir
  removeHostTreeMock.mockReset()
  removeHostTreeMock.mockImplementation(async (dir) => {
    rmSync(dir, { recursive: true, force: true })
  })
})

afterEach(async () => {
  cancelHistoryGc()
  vi.useRealTimers()
  await flushPendingWorktreeHistoryDeletions()
  cancelPendingHistoryTreeRemovalRetries()
  if (originalXdgDataHome === undefined) {
    delete process.env.XDG_DATA_HOME
  } else {
    process.env.XDG_DATA_HOME = originalXdgDataHome
  }
  rmSync(userDataDir, { recursive: true, force: true })
})

describe('history GC prune decisions', () => {
  it('keeps every directory whose ownership cannot be established', async () => {
    seedDecisionMatrix()

    await runHistoryGc(new Set([LIVE_WORKTREE_ID]))

    const after = survivingDirs()
    for (const kept of [
      'live-old',
      'live-young',
      'orphan-young',
      'no-meta',
      'malformed-meta',
      'truncated-meta',
      'empty-meta',
      'array-meta',
      'null-meta',
      'no-worktree-id',
      'oversize-meta',
      'meta-is-a-dir',
      'empty-dir'
    ]) {
      expect(after.has(kept)).toBe(true)
    }
    expect(after.has('orphan-old')).toBe(false)
    expect(after.has('orphan-no-createdat')).toBe(false)
    expect(after.has('orphan-unparseable-createdat')).toBe(false)
    expect(existsSync(join(historyRoot, 'stray-file'))).toBe(true)
  })
})

describe('history GC live owners', () => {
  it('keeps the floating terminal history while a real workspace is known', async () => {
    seedDir('floating', { 'meta.json': meta(FLOATING_TERMINAL_WORKTREE_ID, OLD), zsh_history: 'f' })
    seedDir('orphan', { 'meta.json': meta(DEAD_WORKTREE_ID, OLD) })
    const fishDir = join(userDataDir, 'fish')
    mkdirSync(fishDir)
    const fishFile = join(fishDir, `orca_${hashWorktreeId(FLOATING_TERMINAL_WORKTREE_ID)}_history`)
    writeFileSync(fishFile, 'f')
    const old = new Date(Date.now() - OLD)
    utimesSync(fishFile, old, old)

    const { liveWorktreeIds } = knownOwners([LIVE_WORKTREE_ID])
    await runHistoryGc(liveWorktreeIds)

    expect([...survivingDirs()]).toEqual(['floating'])
    expect(existsSync(fishFile)).toBe(true)
  })

  it('keeps an empty live set empty so GC still prunes nothing', () => {
    expect(knownOwners([]).liveWorktreeIds.size).toBe(0)
  })
})

describe('history GC daemon session folders', () => {
  it('retains a WSL tombstone and reused fish history until its owner is gone', async () => {
    const pending = join(userDataDir, 'terminal-history-wsl', 'fixture', PENDING_DELETE_DIR_NAME)
    const hostOnly = join(pending, `${hashWorktreeId(LIVE_WORKTREE_ID)}.3.4`)
    mkdirSync(hostOnly, { recursive: true })
    writeFileSync(join(hostOnly, 'meta.json'), JSON.stringify({ worktreeId: LIVE_WORKTREE_ID }))
    const files = [LIVE_WORKTREE_ID, DEAD_WORKTREE_ID].map((id) => {
      const hash = hashWorktreeId(id)
      const fishSession = `orca_${hash}`
      const dir = join(pending, `${hash}.1.2`)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'meta.json'), JSON.stringify({ fishSession, worktreeId: id }))
      const file = join(userDataDir, fishSession)
      writeFileSync(file, 'commands')
      return file
    })

    await runHistoryGc(new Set(), async () => knownOwners([LIVE_WORKTREE_ID]))
    await flushPendingWorktreeHistoryDeletions()
    expect(readdirSync(pending)).toEqual([`${hashWorktreeId(LIVE_WORKTREE_ID)}.1.2`])
    expect(files.map((file) => existsSync(file))).toEqual([true, false])

    await runHistoryGc(new Set(), async () => knownOwners(['repo-1::/other']))
    await flushPendingWorktreeHistoryDeletions()
    expect(readdirSync(pending)).toEqual([])
    expect(files.map((file) => existsSync(file))).toEqual([false, false])
  })

  it('leaves pending WSL history untouched when the full catalog is unreadable', async () => {
    const pending = join(
      userDataDir,
      'terminal-history-wsl',
      'fixture',
      PENDING_DELETE_DIR_NAME,
      'old'
    )
    mkdirSync(pending, { recursive: true })
    await runHistoryGc(new Set([LIVE_WORKTREE_ID]), async () => knownOwners([]))
    expect(existsSync(pending)).toBe(true)
  })

  it('keeps tagged history rediscovered while the daemon inventory was pending', async () => {
    seedDir('rediscovered', { 'meta.json': meta(DEAD_WORKTREE_ID, OLD) })
    seedDir('gone', { 'meta.json': meta('repo-1::/gone', OLD) })
    await runHistoryGc(new Set([LIVE_WORKTREE_ID]), async () => ({
      liveWorktreeIds: new Set([LIVE_WORKTREE_ID, DEAD_WORKTREE_ID]),
      localRepoPaths: new Map(),
      liveSessionIds: null,
      referencedSessionIds: () => new Set()
    }))
    expect([...survivingDirs()]).toEqual(['rediscovered'])
  })

  it('keeps history on unknown inventory and checks again on the next scan', async () => {
    const repo = join(userDataDir, 'repo')
    mkdirSync(repo)
    const gone = `repo-1::${join(userDataDir, 'gone')}`
    const dirs = ['stopped1', 'running1'].map((suffix) => {
      const dir = seedDir(encodeURIComponent(`${gone}@@${suffix}`), { 'scrollback.bin': suffix })
      const old = new Date(Date.now() - OLD)
      utimesSync(dir, old, old)
      return dir
    })
    let inventory: Set<string> | null = null
    const scan = () =>
      runHistoryGc(new Set([`repo-1::${repo}`]), async () => ({
        liveWorktreeIds: new Set([`repo-1::${repo}`]),
        localRepoPaths: new Map([['repo-1', repo]]),
        liveSessionIds: inventory,
        referencedSessionIds: () => new Set()
      }))

    await scan()
    expect(dirs.map((dir) => existsSync(dir))).toEqual([true, true])
    inventory = new Set([`${gone}@@running1`])
    await scan()
    expect(dirs.map((dir) => existsSync(dir))).toEqual([false, true])
  })

  it('prunes only stopped sessions of forgotten worktrees whose folder is gone', async () => {
    const workspaces = join(userDataDir, 'workspaces')
    const repoPath = join(userDataDir, 'repo')
    mkdirSync(join(workspaces, 'kept-on-disk'), { recursive: true })
    mkdirSync(join(workspaces, 'live'))
    mkdirSync(join(userDataDir, 'unmounted-mount-point'))
    writeFileSync(join(userDataDir, 'unmounted-mount-point', '.keep'), '')
    mkdirSync(repoPath)
    writeFileSync(join(repoPath, 'README'), 'x')
    symlinkSync(join(userDataDir, 'ejected-volume', 'wt'), join(workspaces, 'linked'), 'junction')
    const sessionFolder = (name: string, worktreeId: string, suffix = 'abcd1234'): void => {
      const dir = seedDir(encodeURIComponent(`${worktreeId}@@${suffix}`), {
        'meta.json': JSON.stringify({ cwd: '/', cols: 80, rows: 24, startedAt: 'x' }),
        'scrollback.bin': name
      })
      const old = new Date(Date.now() - OLD)
      utimesSync(dir, old, old)
    }
    const deleted = `repo-1::${join(workspaces, 'deleted')}`
    sessionFolder('deleted', deleted)
    sessionFolder('deleted-running', deleted, 'running1')
    sessionFolder('forgotten-on-disk', `repo-1::${join(workspaces, 'kept-on-disk')}`)
    sessionFolder('live-missing', `repo-1::${join(workspaces, 'live-missing')}`)
    sessionFolder('unmounted', `repo-1::${join(userDataDir, 'unmounted-volume', 'wt')}`)
    sessionFolder('mount-point', `repo-1::${join(userDataDir, 'unmounted-mount-point', 'wt')}`)
    sessionFolder('dangling-link', `repo-1::${join(workspaces, 'linked')}`)
    sessionFolder('saved-tab', `repo-1::${join(workspaces, 'saved-tab')}`)
    sessionFolder('remote-repo', `ssh-repo::${join(workspaces, 'deleted')}`)
    sessionFolder('folder-workspace', 'folder:gone-folder')

    const live = ['live', 'live-missing'].map((name) => `repo-1::${join(workspaces, name)}`)
    await runHistoryGc(new Set(live), {
      localRepoPaths: new Map([['repo-1', repoPath]]),
      liveSessionIds: new Set([`${deleted}@@running1`]),
      referencedSessionIds: () => new Set([`repo-1::${join(workspaces, 'saved-tab')}@@abcd1234`])
    })

    const kept = [...survivingDirs()].map((name) =>
      readFileSync(join(historyRoot, name, 'scrollback.bin'), 'utf8')
    )
    expect(kept.sort()).toEqual([
      'dangling-link',
      'deleted-running',
      'folder-workspace',
      'forgotten-on-disk',
      'live-missing',
      'mount-point',
      'remote-repo',
      'saved-tab',
      'unmounted'
    ])
  })
})

describe('history GC concurrency behaviour', () => {
  it('joins a second call to the in-flight pass instead of walking twice', async () => {
    seedDecisionMatrix()
    const live = new Set([LIVE_WORKTREE_ID])

    seedBulk(64, 64)
    const reachedYield = Promise.withResolvers<void>()
    const releaseYield = Promise.withResolvers<void>()
    const originalYield = eventLoopYield.yieldToEventLoop
    const yieldObserver = vi
      .spyOn(eventLoopYield, 'yieldToEventLoop')
      .mockImplementationOnce(async () => {
        reachedYield.resolve()
        await releaseYield.promise
        await originalYield()
      })

    const first = runHistoryGc(live)
    let second: Promise<void> | undefined
    try {
      await reachedYield.promise
      // Starting a separate pass with this snapshot would delete the first caller's live history.
      second = runHistoryGc(new Set([DEAD_WORKTREE_ID]))
      releaseYield.resolve()
      await Promise.all([first, second])

      expect(survivingDirs().has('live-old')).toBe(true)
      expect(survivingDirs().has('orphan-old')).toBe(false)
    } finally {
      releaseYield.resolve()
      await Promise.all([first, second])
      yieldObserver.mockRestore()
    }
  })

  it('does not run a scheduled pass that was cancelled while resolving live worktrees', async () => {
    seedDecisionMatrix()
    vi.useFakeTimers()
    let resolveLiveIds: (owners: HistoryGcOwners) => void = () => {}
    scheduleHistoryGc(
      () =>
        new Promise<HistoryGcOwners>((resolve) => {
          resolveLiveIds = resolve
        })
    )

    await vi.advanceTimersByTimeAsync(10_000)
    cancelHistoryGc()
    resolveLiveIds({
      liveWorktreeIds: new Set([LIVE_WORKTREE_ID]),
      localRepoPaths: new Map(),
      referencedSessionIds: () => new Set()
    })
    await vi.advanceTimersByTimeAsync(0)

    expect(survivingDirs().has('orphan-old')).toBe(true)
  })
})
