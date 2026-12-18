import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { composeWorktreeId } from '../../../shared/worktree/id'
import type { Tab, TabGroup } from '../../../shared/workspace-layout/tab-groups/tab-types'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../persistence/persistence-test-harness'
import { terminalTab } from '../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { hashWorktreeId } from '../../pty/history/terminal-history-id'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { rekeySeparateGitDirWorktreesAtStartup } from './separate-git-dir-startup'
import {
  adoptSeparateGitDirMainWorktreePair,
  adoptSeparateGitDirWorktreeMeta,
  hasForeignWorktreeIdForRepo
} from './separate-git-dir-worktree-meta'
import { pruneLineageForMissingRepoWorktrees } from './worktree-lineage-pruning'

const execFileAsync = promisify(execFile)
const local = (id: string) => hostWorktreeTarget({ id, hostId: 'local' })

installRealWorkerThreadChildProcesses()

function listedPath(realPath: string): string {
  return process.platform === 'win32' ? realPath.replace(/\\/g, '/') : realPath
}

function makeUnifiedTerminalTab(id: string, worktreeId: string, groupId: string): Tab {
  return {
    id,
    entityId: id,
    groupId,
    worktreeId,
    contentType: 'terminal',
    label: 'Terminal 1',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 100
  }
}

function makeGroup(id: string, worktreeId: string, tabId: string): TabGroup {
  return {
    id,
    worktreeId,
    activeTabId: tabId,
    tabOrder: [tabId]
  }
}

describe('separate-git-dir saved state migration', () => {
  let rootDir = ''

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-sep-git-dir-store-'))
    rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-sep-git-dir-repo-')))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
    rmSync(rootDir, { recursive: true, force: true })
  })

  type SeparateGitDirFixture = {
    storePath: string
    gitDir: string
    checkoutPath: string
    oldId: string
    newId: string
  }

  function createSeparateGitDirFixture(
    name: string,
    storeFolderName = `${name}-store`
  ): SeparateGitDirFixture {
    const storePath = join(rootDir, storeFolderName)
    const gitDir = join(storePath, '.git')
    const checkoutPath = join(rootDir, `${name}-checkout`)
    mkdirSync(gitDir, { recursive: true })
    mkdirSync(checkoutPath, { recursive: true })
    writeFileSync(join(checkoutPath, '.git'), `gitdir: ${listedPath(gitDir)}\n`)
    return {
      storePath,
      gitDir,
      checkoutPath,
      oldId: composeWorktreeId('repo-1', listedPath(storePath)),
      newId: composeWorktreeId('repo-1', listedPath(checkoutPath))
    }
  }

  it('migrates displayName, comment, tabs, layouts, and shell history once and filters out already-migrated repos', async () => {
    const { checkoutPath, oldId, newId } = createSeparateGitDirFixture('main')
    const written = createStore()
    const repo = makeRepo({ id: 'repo-1', path: checkoutPath, kind: 'git' })
    written.addRepo(repo)
    written.setWorktreeMeta(local(oldId), {
      displayName: 'Separate Main',
      comment: 'Keep this note'
    })
    written.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      activeRepoId: 'repo-1',
      activeWorktreeId: oldId,
      activeWorkspaceKey: `worktree:${oldId}`,
      tabsByWorktree: { [oldId]: [terminalTab('term-1', oldId, null, 'pty-1')] },
      unifiedTabs: { [oldId]: [makeUnifiedTerminalTab('term-1', oldId, 'grp-1')] },
      tabGroups: { [oldId]: [makeGroup('grp-1', oldId, 'term-1')] },
      tabGroupLayouts: { [oldId]: { type: 'leaf', groupId: 'grp-1' } },
      activeGroupIdByWorktree: { [oldId]: 'grp-1' }
    })
    await written.flushPendingOrThrowAsync()
    await closeTestStores()

    const historyRoot = join(testState.dir, 'terminal-history')
    mkdirSync(join(historyRoot, hashWorktreeId(oldId)), { recursive: true })
    writeFileSync(join(historyRoot, hashWorktreeId(oldId), 'bash_history'), 'git status\n')

    const store = createStore()
    expect(hasForeignWorktreeIdForRepo(store, repo)).toBe(true)

    const firstPass = await rekeySeparateGitDirWorktreesAtStartup(store, async () => [historyRoot])
    expect([...firstPass.entries()]).toEqual([[oldId, newId]])
    expect(hasForeignWorktreeIdForRepo(store, repo)).toBe(false)

    expect(store.getWorktreeMeta(oldId)).toBeUndefined()
    expect(store.getWorktreeMeta(newId)).toMatchObject({
      displayName: 'Separate Main',
      comment: 'Keep this note',
      priorWorktreeIds: [oldId]
    })
    expect(store.getWorktreeMetaForHost(newId, 'local')).toMatchObject({
      displayName: 'Separate Main',
      comment: 'Keep this note',
      priorWorktreeIds: [oldId]
    })

    const session = store.getWorkspaceSession()
    expect(session.activeWorktreeId).toBe(newId)
    expect(session.activeWorkspaceKey).toBe(`worktree:${newId}`)
    expect(session.tabsByWorktree?.[oldId]).toBeUndefined()
    expect(session.tabsByWorktree?.[newId]?.map((tab) => [tab.id, tab.worktreeId])).toEqual([
      ['term-1', newId]
    ])
    expect(session.unifiedTabs?.[oldId]).toBeUndefined()
    expect(session.unifiedTabs?.[newId]?.map((tab) => [tab.id, tab.worktreeId])).toEqual([
      ['term-1', newId]
    ])
    expect(session.tabGroups?.[oldId]).toBeUndefined()
    expect(session.tabGroups?.[newId]?.map((group) => [group.id, group.worktreeId])).toEqual([
      ['grp-1', newId]
    ])
    expect(session.tabGroupLayouts?.[oldId]).toBeUndefined()
    expect(session.tabGroupLayouts?.[newId]).toEqual({ type: 'leaf', groupId: 'grp-1' })
    expect(session.activeGroupIdByWorktree?.[oldId]).toBeUndefined()
    expect(session.activeGroupIdByWorktree?.[newId]).toBe('grp-1')
    expect(existsSync(join(historyRoot, hashWorktreeId(newId), 'bash_history'))).toBe(true)

    const secondPass = await rekeySeparateGitDirWorktreesAtStartup(store, async () => [historyRoot])
    expect(secondPass.size).toBe(0)
    expect(store.getWorktreeMeta(newId)?.displayName).toBe('Separate Main')
  })

  it('preserves destination backfill on session-only stale rows, ignores passive session stamps, and refuses to clobber user state', async () => {
    const backfill = createSeparateGitDirFixture('backfill')
    const store = createStore()
    const repo = makeRepo({ id: 'repo-1', path: backfill.checkoutPath, kind: 'git' })
    store.addRepo(repo)
    // Session-only stale ID + discovery backfill and passive non-tab session stamps on destination.
    store.setWorktreeMeta(local(backfill.newId), {
      instanceId: 'keep-instance',
      sortOrder: 7,
      projectId: 'proj-1',
      lastActivityAt: 500,
      isUnread: false
    })
    store.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [backfill.oldId]: [terminalTab('term-old', backfill.oldId, null, 'pty-old')],
        [backfill.newId]: []
      },
      defaultTerminalTabsAppliedByWorktreeId: { [backfill.newId]: true },
      lastVisitedAtByWorktreeId: { [backfill.newId]: 500 }
    })

    const migrated = await rekeySeparateGitDirWorktreesAtStartup(store, async () => [])
    expect([...migrated.entries()]).toEqual([[backfill.oldId, backfill.newId]])
    expect(store.getWorktreeMeta(backfill.newId)).toMatchObject({
      instanceId: 'keep-instance',
      sortOrder: 7,
      projectId: 'proj-1',
      lastActivityAt: 500,
      priorWorktreeIds: [backfill.oldId]
    })
    expect(store.getWorkspaceSession().tabsByWorktree?.[backfill.newId]?.[0]?.id).toBe('term-old')

    const collision = createSeparateGitDirFixture('collision')
    const collisionRepo = makeRepo({ id: 'repo-2', path: collision.checkoutPath, kind: 'git' })
    const oldCollisionId = composeWorktreeId('repo-2', listedPath(collision.storePath))
    const newCollisionId = composeWorktreeId('repo-2', listedPath(collision.checkoutPath))
    store.addRepo(collisionRepo)
    store.setWorktreeMeta(local(oldCollisionId), {
      displayName: 'Legacy Name',
      comment: 'Legacy Comment'
    })
    store.setWorktreeMeta(local(newCollisionId), {
      displayName: 'Existing Target Name',
      comment: 'Existing Target Comment'
    })
    store.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [oldCollisionId]: [terminalTab('legacy-tab', oldCollisionId, null, 'pty-legacy')],
        [newCollisionId]: [terminalTab('target-tab', newCollisionId, null, 'pty-target')]
      }
    })

    expect(
      adoptSeparateGitDirMainWorktreePair(
        store,
        collisionRepo,
        collision.storePath,
        listedPath(collision.checkoutPath)
      )
    ).toBe(false)
    expect(store.getWorktreeMeta(newCollisionId)).toMatchObject({
      displayName: 'Existing Target Name',
      comment: 'Existing Target Comment'
    })
    expect(store.getWorkspaceSession().tabsByWorktree?.[newCollisionId]?.[0]?.id).toBe('target-tab')
  })

  it('migrates a separate git dir under a worktrees parent folder while skipping linked worktrees with commondir', async () => {
    const underWorktrees = createSeparateGitDirFixture('wt-parent', 'worktrees')
    const sharedStore = join(rootDir, 'shared-store')
    const linkedAdmin = join(sharedStore, '.git', 'worktrees', 'feat')
    const linkedPath = join(rootDir, 'linked-feat')
    mkdirSync(linkedAdmin, { recursive: true })
    mkdirSync(linkedPath, { recursive: true })
    writeFileSync(join(linkedAdmin, 'commondir'), '../..\n')
    writeFileSync(join(linkedPath, '.git'), `gitdir: ${listedPath(linkedAdmin)}\n`)

    const store = createStore()
    store.addRepo(makeRepo({ id: 'repo-1', path: underWorktrees.checkoutPath, kind: 'git' }))
    store.addRepo(makeRepo({ id: 'repo-linked', path: linkedPath, kind: 'git' }))
    store.setWorktreeMeta(local(underWorktrees.oldId), { displayName: 'Under Worktrees Dir' })
    const linkedStoreId = composeWorktreeId('repo-linked', listedPath(sharedStore))
    store.setWorktreeMeta(local(linkedStoreId), { displayName: 'Shared Main' })

    const moved = await rekeySeparateGitDirWorktreesAtStartup(store, async () => [])
    expect([...moved.entries()]).toEqual([[underWorktrees.oldId, underWorktrees.newId]])
    expect(store.getWorktreeMeta(underWorktrees.newId)?.displayName).toBe('Under Worktrees Dir')
    expect(store.getWorktreeMeta(linkedStoreId)?.displayName).toBe('Shared Main')
  })

  it('adopts before lineage pruning on listing and never re-keys an upgraded folder onto a linked worktree', async () => {
    const storeDir = join(rootDir, 'real-git-store')
    const gitDir = join(storeDir, '.git')
    const checkoutDir = join(rootDir, 'real-checkout')
    const linkedDir = join(rootDir, 'real-linked')
    mkdirSync(storeDir, { recursive: true })
    await execFileAsync('git', ['init', '-qb', 'main', '--separate-git-dir', gitDir, checkoutDir])
    await execFileAsync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--allow-empty',
        '-qm',
        'seed'
      ],
      { cwd: checkoutDir }
    )
    await execFileAsync('git', ['worktree', 'add', '-qb', 'feat', linkedDir], { cwd: checkoutDir })

    const gitWorktrees = await readWorktreeList(checkoutDir)
    const listedCheckout = listedPath(checkoutDir)
    const listedStore = listedPath(storeDir)
    const listedLinked = listedPath(linkedDir)
    const oldId = composeWorktreeId('repo-real', listedStore)
    const newId = composeWorktreeId('repo-real', listedCheckout)
    const childId = composeWorktreeId('repo-real', listedLinked)

    const store = createStore()
    const upgradedRepo = makeRepo({
      id: 'repo-real',
      path: checkoutDir,
      kind: 'git',
      folderUpgradeGitRootPath: listedCheckout
    })
    store.addRepo(upgradedRepo)
    store.setWorktreeMeta(local(oldId), {
      displayName: 'Real Main',
      instanceId: 'inst-main-1'
    })
    store.setWorktreeMeta(local(childId), {
      displayName: 'Feature WT',
      instanceId: 'inst-child-1'
    })
    store.setWorktreeLineage(local(childId), {
      worktreeId: childId,
      worktreeInstanceId: 'inst-child-1',
      parentWorktreeId: oldId,
      parentWorktreeInstanceId: 'inst-main-1',
      origin: 'manual',
      capture: { source: 'manual-action', confidence: 'explicit' },
      createdAt: 100
    })

    // Calling adoption with only a linked worktree row must never migrate main state onto it.
    expect(
      adoptSeparateGitDirWorktreeMeta(
        store,
        upgradedRepo,
        [{ path: listedLinked, isMainWorktree: false }],
        false
      )
    ).toBe(false)
    expect(store.getWorktreeMeta(childId)?.displayName).toBe('Feature WT')
    expect(store.getWorktreeMeta(oldId)?.displayName).toBe('Real Main')

    // Listing-time lineage pruning adopts first so parent instanceId and child lineage survive.
    const repo = makeRepo({ id: 'repo-real', path: checkoutDir, kind: 'git' })
    pruneLineageForMissingRepoWorktrees(store, repo, gitWorktrees)
    expect(store.getWorktreeMeta(newId)).toMatchObject({
      displayName: 'Real Main',
      instanceId: 'inst-main-1',
      priorWorktreeIds: [oldId]
    })
    expect(store.getAllWorktreeLineage()[childId]).toMatchObject({
      worktreeId: childId,
      parentWorktreeId: newId,
      parentWorktreeInstanceId: 'inst-main-1'
    })
  })
})
