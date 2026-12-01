import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { createWorktreePreparationLockReason } from '../../../../shared/worktree/creation/create-preparation'
import {
  discardPreparedWorktree,
  finalizePreparedWorktree,
  prepareWorktreeCreateCheckout
} from '../../../git/worktrees/creation/worktree-create-preparation'
import {
  _resetPreparationAdminRegistryForTests,
  beginTrackedPreparationAdminCreate,
  beginTrackedPreparationAdminDiscard,
  beginTrackedPreparationAdminRefreshByLockPath,
  confirmTrackedPreparationAdminCreate,
  finishTrackedPreparationAdminDiscard,
  finishTrackedPreparationAdminRefresh
} from '../../../git/worktrees/creation/worktree-preparation-admin-registry'
import { refreshPreparedWorktreeTip } from '../../../git/worktrees/creation/worktree-preparation-tip-refresh'
import {
  invalidateWorktreeCatalogForRepo,
  readWorktreeCatalog
} from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { diffGitCommon, type GitCommonSnapshot } from '../git/worktree-git-common-snapshot-diff'
import {
  collectLocalWorktreeBaseChanges,
  hasCollectedWorktreeBaseChanges
} from './worktree-base-directory-change-collector'
import {
  classifyWorktreeBaseChange,
  type WorktreeBaseWatchTarget
} from './worktree-base-directory-event-filter'

const execFileAsync = promisify(execFile)

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

function gitCommonTarget(repoId: string, commonDir: string): WorktreeBaseWatchTarget {
  return {
    key: `git-common:local:${commonDir}`,
    kind: 'git-common',
    path: commonDir,
    repos: new Map([[repoId, { repoId, repoName: 'repo', nestWorkspaces: false }]])
  }
}

function spareLifecycleEvents(
  commonDir: string,
  entryName: string
): {
  create: { type: 'create' | 'update' | 'delete'; path: string }[]
  refresh: { type: 'create' | 'update' | 'delete'; path: string }[]
  discard: { type: 'create' | 'update' | 'delete'; path: string }[]
} {
  const entry = join(commonDir, 'worktrees', entryName)
  return {
    create: [
      { type: 'create', path: entry },
      { type: 'create', path: join(entry, 'locked') },
      { type: 'update', path: join(entry, 'locked') },
      { type: 'create', path: join(entry, 'gitdir') },
      { type: 'update', path: join(entry, 'gitdir') },
      { type: 'create', path: join(entry, 'HEAD') },
      { type: 'create', path: join(entry, 'index') },
      { type: 'create', path: join(entry, 'logs', 'HEAD') },
      { type: 'create', path: join(entry, 'config.worktree') }
    ],
    refresh: [
      { type: 'update', path: join(entry, 'HEAD') },
      { type: 'update', path: join(entry, 'index') },
      { type: 'update', path: join(entry, 'logs', 'HEAD') }
    ],
    discard: [
      { type: 'delete', path: join(entry, 'HEAD') },
      { type: 'delete', path: join(entry, 'locked') },
      { type: 'delete', path: join(entry, 'gitdir') },
      { type: 'delete', path: join(entry, 'index') },
      { type: 'delete', path: join(entry, 'logs', 'HEAD') },
      { type: 'delete', path: entry }
    ]
  }
}

const tempDirs: string[] = []

async function createRealGitRepo(): Promise<{
  root: string
  repoPath: string
  commonDir: string
}> {
  const rawRoot = await mkdtemp(join(tmpdir(), 'orca-spare-watch-'))
  tempDirs.push(rawRoot)
  const root = await realpath(rawRoot)
  const repoPath = join(root, 'repo')
  await git(root, ['init', '-b', 'main', repoPath])
  await git(repoPath, ['config', 'user.email', 'test@orca.local'])
  await git(repoPath, ['config', 'user.name', 'Orca Test'])
  await writeFile(join(repoPath, 'README.md'), 'v1\n')
  await git(repoPath, ['add', 'README.md'])
  await git(repoPath, ['commit', '-m', 'init'])
  // Seed one real linked worktree so `.git/worktrees` exists like an active workspace repo.
  await git(repoPath, ['worktree', 'add', '-b', 'existing', join(root, 'existing-wt'), 'main'])
  const commonDir = await realpath(join(repoPath, '.git'))
  return { root, repoPath, commonDir }
}

afterEach(async () => {
  _resetPreparationAdminRegistryForTests()
  setWorktreeCatalogRouteResolver(null)
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {}))
  )
})

describe('spare preparation admin-entry watcher filtering', () => {
  it('suppresses real spare upkeep while keeping external worktrees, unlock, and promotion structural', async () => {
    const { root, repoPath, commonDir } = await createRealGitRepo()
    const repoId = 'repo-real-git'
    const target = gitCommonTarget(repoId, commonDir)

    const prepId = `${process.pid}-11111111-1111-4111-8111-111111111111`
    const preparedPath = join(root, 'ws', '.orca-preparing', prepId)
    const lockReason = createWorktreePreparationLockReason(prepId)

    await prepareWorktreeCreateCheckout(repoPath, preparedPath, 'main', lockReason)
    const events = spareLifecycleEvents(commonDir, prepId)

    // Create + lock + gitdir + HEAD/index/reflog updates for the tracked spare produce no watcher changes.
    expect(
      hasCollectedWorktreeBaseChanges(collectLocalWorktreeBaseChanges(target, events.create))
    ).toBe(false)

    // Advance main and refresh the spare tip: still zero structural/head/status refresh.
    await writeFile(join(repoPath, 'README.md'), 'v2\n')
    await git(repoPath, ['commit', '-am', 'second'])
    await refreshPreparedWorktreeTip(repoPath, preparedPath, 'main', lockReason)
    expect(
      hasCollectedWorktreeBaseChanges(collectLocalWorktreeBaseChanges(target, events.refresh))
    ).toBe(false)

    // Discard the spare: deletion events produce zero structural refresh.
    const outcome = await discardPreparedWorktree(repoPath, preparedPath, {}, lockReason)
    expect(outcome).toBe('removed')
    expect(
      hasCollectedWorktreeBaseChanges(collectLocalWorktreeBaseChanges(target, events.discard))
    ).toBe(false)

    // External `git worktree add` (even using a preparation-shaped name) is NOT tracked and MUST refresh.
    const externalName = `${process.pid}-22222222-2222-4222-8222-222222222222`
    const externalPath = join(root, 'external', externalName)
    await git(repoPath, ['worktree', 'add', '-b', 'external-branch', externalPath, 'main'])
    const externalEvents = spareLifecycleEvents(commonDir, externalName)
    expect(
      collectLocalWorktreeBaseChanges(target, externalEvents.create).structureRepoIds
    ).toEqual([repoId])

    await git(repoPath, ['worktree', 'remove', '--force', externalPath])
    expect(
      collectLocalWorktreeBaseChanges(target, externalEvents.discard).structureRepoIds
    ).toEqual([repoId])

    // External unlock (`delete locked`) on a ready spare must trigger structural refresh and untrack it.
    const unlockedPrepId = `${process.pid}-33333333-3333-4333-8333-333333333333`
    const unlockedPreparedPath = join(root, 'ws', '.orca-preparing', unlockedPrepId)
    const unlockedReason = createWorktreePreparationLockReason(unlockedPrepId)
    await prepareWorktreeCreateCheckout(repoPath, unlockedPreparedPath, 'main', unlockedReason)
    const unlockedEntry = join(commonDir, 'worktrees', unlockedPrepId)
    expect(
      classifyWorktreeBaseChange(target, { type: 'delete', path: join(unlockedEntry, 'locked') })
        .structureRepoIds
    ).toEqual([repoId])
    // Once untracked by external unlock, subsequent HEAD moves pass through normally.
    expect(
      classifyWorktreeBaseChange(target, { type: 'update', path: join(unlockedEntry, 'HEAD') })
        .headMoveRepoIds
    ).toEqual([repoId])
    await git(repoPath, ['worktree', 'remove', '--force', '--force', unlockedPreparedPath])

    // Promotion (`finalizePreparedWorktree`) untracks before move/unlock so structural events surface.
    const promotedPrepId = `${process.pid}-44444444-4444-4444-8444-444444444444`
    const promotedPreparedPath = join(root, 'ws', '.orca-preparing', promotedPrepId)
    const promotedTargetPath = join(root, 'ws', 'promoted-workspace')
    const promotedReason = createWorktreePreparationLockReason(promotedPrepId)
    await prepareWorktreeCreateCheckout(repoPath, promotedPreparedPath, 'main', promotedReason)
    await finalizePreparedWorktree(
      repoPath,
      promotedPreparedPath,
      promotedTargetPath,
      'promoted-branch',
      'main',
      false,
      {},
      promotedReason
    )
    const promotedEntry = join(commonDir, 'worktrees', promotedPrepId)
    expect(
      classifyWorktreeBaseChange(target, { type: 'update', path: join(promotedEntry, 'gitdir') })
        .structureRepoIds
    ).toEqual([repoId])
    expect(
      classifyWorktreeBaseChange(target, { type: 'delete', path: join(promotedEntry, 'locked') })
        .structureRepoIds
    ).toEqual([repoId])
  })

  it('normalizes Windows extended-length lock paths against watched git-common targets', async () => {
    const repoId = 'repo-win'
    const commonDir = 'C:\\Users\\dev\\repo\\.git'
    const entryName = '999-55555555-5555-4555-8555-555555555555'
    await confirmTrackedPreparationAdminCreate(
      null,
      `\\\\?\\C:\\Users\\dev\\repo\\.git\\worktrees\\${entryName}\\locked`
    )
    const target: WorktreeBaseWatchTarget = {
      key: `git-common:local:${commonDir}`,
      kind: 'git-common',
      path: commonDir,
      repos: new Map([[repoId, { repoId, repoName: 'repo', nestWorkspaces: false }]])
    }
    expect(
      classifyWorktreeBaseChange(target, {
        type: 'create',
        path: `${commonDir}\\worktrees\\${entryName}\\locked`
      }).structureRepoIds
    ).toEqual([])
    expect(
      classifyWorktreeBaseChange(target, {
        type: 'create',
        path: `${commonDir}\\worktrees\\external-wt\\locked`
      }).structureRepoIds
    ).toEqual([repoId])
  })

  // Perf contract (Item 810): spare upkeep across N and 10N cycles triggers 0 visible catalog rescans
  // at a 1,900-workspace fleet, while external add/remove still invalidate and rescan.
  it.each([10, 100])(
    'keeps visible catalog at 1 scan across %i spare upkeep cycles on a 1,900-workspace fleet',
    async (cycles) => {
      const repoPath = `/repos/fleet-spare-${cycles}`
      const commonDir = `${repoPath}/.git`
      const repo: Repo = {
        id: `fleet-spare-repo-${cycles}`,
        path: repoPath,
        displayName: 'fleet-spare',
        badgeColor: 'blue',
        addedAt: 0,
        kind: 'git'
      }
      const target = gitCommonTarget(repo.id, commonDir)
      const rows = Array.from({ length: 1_900 }, (_, i) => ({
        path: i === 0 ? repoPath : `${repoPath}-wt-${i}`,
        head: 'a'.repeat(40),
        branch: `refs/heads/wt-${i}`,
        isBare: false,
        isMainWorktree: i === 0
      }))

      invalidateWorktreeCatalogForRepo(repo.id)
      let catalogScans = 0
      const readVisible = () =>
        readWorktreeCatalog(
          repo,
          'local:default',
          { kind: 'runtime', maxAgeMs: 60_000 },
          {
            scan: async () => {
              catalogScans += 1
              return { kind: 'rows' as const, worktrees: rows }
            }
          }
        )

      const dispatchWatcherEvents = (
        events: { type: 'create' | 'update' | 'delete'; path: string }[]
      ): void => {
        const collected = collectLocalWorktreeBaseChanges(target, events)
        for (const repoId of collected.structureRepoIds) {
          invalidateWorktreeCatalogForRepo(repoId)
        }
      }

      await readVisible()
      expect(catalogScans).toBe(1)

      let prevSnapshot: GitCommonSnapshot = {
        worktreesDirSignature: '100:100:42:1024',
        worktreesDirIdentity: '42',
        entries: new Map(),
        primarySignatures: new Map(),
        statusRefPaths: new Set(),
        statusRefSignatures: new Map(),
        didFullScan: false
      }

      for (let i = 0; i < cycles; i++) {
        const entryName = `${process.pid}-aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`
        const adminDir = join(commonDir, 'worktrees', entryName)
        const lockPath = join(adminDir, 'locked')
        const life = spareLifecycleEvents(commonDir, entryName)

        // Tracked create -> confirm -> tip refresh -> discard, plus same-inode reconciliation diff.
        const createHandle = await beginTrackedPreparationAdminCreate(
          repoPath,
          join(repoPath, '.orca-preparing', entryName)
        )
        await confirmTrackedPreparationAdminCreate(createHandle, lockPath)
        dispatchWatcherEvents(life.create)
        await readVisible()

        const refreshHandle = await beginTrackedPreparationAdminRefreshByLockPath(lockPath)
        dispatchWatcherEvents(life.refresh)
        finishTrackedPreparationAdminRefresh(refreshHandle)
        await readVisible()

        const discardHandle = await beginTrackedPreparationAdminDiscard(adminDir)
        dispatchWatcherEvents(life.discard)
        finishTrackedPreparationAdminDiscard(discardHandle)

        // Reconciliation sees updated worktreesDir mtime on the same inode after spare create+discard.
        const nextSnapshot: GitCommonSnapshot = {
          ...prevSnapshot,
          worktreesDirSignature: `${101 + i}:${101 + i}:42:1024`
        }
        const reconciliationEvents = diffGitCommon(commonDir, prevSnapshot, nextSnapshot)
        prevSnapshot = nextSnapshot
        dispatchWatcherEvents(reconciliationEvents)
        await readVisible()
      }

      expect(catalogScans).toBe(1)

      // External `git worktree add` and `git worktree remove` still trigger structural rescans.
      const extAdd = spareLifecycleEvents(commonDir, basename('/tmp/external-added'))
      dispatchWatcherEvents(extAdd.create)
      await readVisible()
      expect(catalogScans).toBe(2)

      dispatchWatcherEvents(extAdd.discard)
      await readVisible()
      expect(catalogScans).toBe(3)
    }
  )
})
