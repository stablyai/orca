import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import {
  createWorktreeHeadIdentityCache,
  readGitCommonHeadIdentities
} from './worktree-head-identity-reader'
import { buildWorktreeBaseDirectoryWatchTargets } from './worktree-base-directory-watch-targets'
import {
  allCachedWorktreePaths,
  cachedWorktreePathsForScope
} from './worktree-head-identity-cached-paths'
import { classifyWorktreeBaseChange } from './worktree-base-directory-event-filter'
import {
  FULL_HEAD_IDENTITY_SCOPE,
  headIdentityEntryKey,
  mergeHeadIdentityScopes,
  PACKED_REFS_HEAD_IDENTITY_SCOPE
} from './worktree-head-identity-scope'

const readIdentities = async (
  ...args: Parameters<typeof readGitCommonHeadIdentities>
): Promise<Awaited<ReturnType<typeof readGitCommonHeadIdentities>>['identities']> =>
  (await readGitCommonHeadIdentities(...args)).identities

const OID_A = 'a'.repeat(40)
const OID_B = 'b'.repeat(40)
const OID_C = 'c'.repeat(40)

describe('readGitCommonHeadIdentities', () => {
  const roots: string[] = []

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
  })

  async function makeCommonDir(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'orca-head-reader-'))
    roots.push(root)
    const commonDir = join(root, 'checkout', '.git')
    await mkdir(commonDir, { recursive: true })
    return commonDir
  }

  async function writeLooseRef(commonDir: string, ref: string, oid: string): Promise<void> {
    const refPath = join(commonDir, ...ref.split('/'))
    await mkdir(dirname(refPath), { recursive: true })
    await writeFile(refPath, `${oid}\n`)
  }

  async function addLinkedWorktree(
    commonDir: string,
    name: string,
    worktreePath: string,
    headContent: string
  ): Promise<void> {
    const entry = join(commonDir, 'worktrees', name)
    await mkdir(entry, { recursive: true })
    await writeFile(join(entry, 'HEAD'), `${headContent}\n`)
    await writeFile(join(entry, 'gitdir'), `${join(worktreePath, '.git')}\n`)
  }

  it('reads loose and packed HEAD refs for primary and linked worktrees', async () => {
    const commonDir = await makeCommonDir()
    await writeFile(join(commonDir, 'HEAD'), 'ref: refs/heads/main\n')
    await writeLooseRef(commonDir, 'refs/heads/main', OID_A)
    await writeLooseRef(commonDir, 'refs/heads/relative', OID_B)
    await writeFile(
      join(commonDir, 'packed-refs'),
      `# pack-refs with: peeled fully-peeled sorted\n${OID_C} refs/heads/feature\n^${OID_A}\n${OID_C} refs/heads/main\n`
    )
    const linkedPath = join(dirname(commonDir), '..', 'linked-wt')
    await addLinkedWorktree(commonDir, 'linked-wt', linkedPath, 'ref: refs/heads/feature')
    const relative = join(commonDir, 'worktrees', 'rel-wt')
    await mkdir(relative, { recursive: true })
    await writeFile(join(relative, 'HEAD'), 'ref: refs/heads/relative\n')
    await writeFile(join(relative, 'gitdir'), `${join('..', '..', '..', '..', 'rel-wt', '.git')}\n`)

    const identities = await readIdentities(commonDir)

    expect(identities).toContainEqual({
      worktreePath: dirname(commonDir),
      head: OID_A,
      branch: 'refs/heads/main'
    })
    expect(identities).toContainEqual({
      worktreePath: linkedPath,
      head: OID_C,
      branch: 'refs/heads/feature'
    })
    expect(identities).toContainEqual({
      worktreePath: join(dirname(commonDir), '..', 'rel-wt'),
      head: OID_B,
      branch: 'refs/heads/relative'
    })
  })

  it('rejects traversal-shaped symrefs instead of reading outside the common dir', async () => {
    const commonDir = await makeCommonDir()
    // Crafted HEAD ref names must not traverse through Windows backslash separators.
    await writeFile(join(dirname(commonDir), '..', 'outside.txt'), 'secret\n')
    for (const ref of [
      'refs/heads/../../../outside.txt',
      'refs\\..\\..\\..\\outside.txt',
      'refs/heads/evil:name',
      'refs//heads'
    ]) {
      await writeFile(join(commonDir, 'HEAD'), `ref: ${ref}\n`)
      expect(await readIdentities(commonDir)).toEqual([])
    }
  })

  it('updates primary, packed, and loose branch refs on packed-refs scope while honoring concurrent HEAD checkouts', async () => {
    const commonDir = await makeCommonDir()
    await writeFile(join(commonDir, 'HEAD'), `ref: refs/heads/main\n`)

    const count = 80
    const packedLines = [
      '# pack-refs with: peeled fully-peeled sorted',
      `${OID_A} refs/heads/main`,
      `${OID_B} refs/heads/target-branch`
    ]
    for (let i = 0; i < count; i += 1) {
      const branch = `refs/heads/wt-${i}`
      const wtPath = join(dirname(commonDir), '..', `wt-${i}`)
      await addLinkedWorktree(commonDir, `wt-${i}`, wtPath, `ref: ${branch}`)
      if (i < 5) {
        await writeLooseRef(commonDir, branch, OID_A)
      } else {
        packedLines.push(`${OID_A} ${branch}`)
      }
    }
    await writeFile(join(commonDir, 'packed-refs'), `${packedLines.join('\n')}\n`)

    const cache = createWorktreeHeadIdentityCache()
    const cold = await readGitCommonHeadIdentities(commonDir, cache, FULL_HEAD_IDENTITY_SCOPE)
    expect(cold.complete).toBe(true)
    expect(cold.identities.length).toBe(count + 1)

    // Move primary packed ref, move a late linked packed ref, move a loose ref, delete a packed ref,
    // and concurrently switch wt-1's HEAD to another branch in the same merged batch.
    const movedPackedIndex = count - 1
    packedLines[1] = `${OID_C} refs/heads/main`
    packedLines[packedLines.length - 1] = `${OID_B} refs/heads/wt-${movedPackedIndex}`
    // Remove wt-10 from packed-refs so it no longer resolves.
    const nextPackedLines = packedLines.filter((line) => !line.endsWith(' refs/heads/wt-10'))
    await writeFile(join(commonDir, 'packed-refs'), `${nextPackedLines.join('\n')}\n`)
    await writeLooseRef(commonDir, 'refs/heads/wt-2', OID_C)
    await writeFile(join(commonDir, 'worktrees', 'wt-1', 'HEAD'), 'ref: refs/heads/target-branch\n')

    const mergedScope = mergeHeadIdentityScopes(PACKED_REFS_HEAD_IDENTITY_SCOPE, {
      all: false,
      packedRefs: false,
      primary: false,
      listing: false,
      entryNames: new Set([headIdentityEntryKey('wt-1')])
    })
    const warm = await readGitCommonHeadIdentities(commonDir, cache, mergedScope)
    expect(warm.complete).toBe(true)
    const byPath = new Map(warm.identities.map((id) => [id.worktreePath, id]))
    expect(byPath.get(dirname(commonDir))?.head).toBe(OID_C)
    expect(byPath.get(join(dirname(commonDir), '..', `wt-${movedPackedIndex}`))?.head).toBe(OID_B)
    expect(byPath.get(join(dirname(commonDir), '..', 'wt-2'))?.head).toBe(OID_C)
    expect(byPath.get(join(dirname(commonDir), '..', 'wt-1'))).toEqual({
      worktreePath: join(dirname(commonDir), '..', 'wt-1'),
      head: OID_B,
      branch: 'refs/heads/target-branch'
    })
    expect(byPath.has(join(dirname(commonDir), '..', 'wt-10'))).toBe(false)
  })

  it('classifies packed-refs as packed-refs head-move + full git-status invalidation rather than structural worktree change', () => {
    const change = classifyWorktreeBaseChange(
      {
        key: 'git-common:local:/repo/.git',
        kind: 'git-common',
        path: '/repo/.git',
        repos: new Map([['repo-1', { repoId: 'repo-1', repoName: 'repo', nestWorkspaces: true }]])
      },
      { type: 'update', path: '/repo/.git/packed-refs' }
    )
    expect(change.structureRepoIds).toEqual([])
    expect(change.headIdentityRepoIds).toEqual(['repo-1'])
    expect(change.headMoveRepoIds).toEqual(['repo-1'])
    expect(change.headIdentityScope.all).toBe(false)
    expect(change.headIdentityScope.packedRefs).toBe(true)
    expect(change.gitStatusScope.all).toBe(true)
  })
})

describe('separate-git-dir head-identity watcher alignment', () => {
  const roots: string[] = []

  afterEach(async () => {
    await closeTestStores()
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
  })

  function expectedListedPath(realPath: string): string {
    return process.platform === 'win32' ? realPath.replace(/\\/g, '/') : realPath
  }

  type SeparateRepoFixture = {
    root: string
    commonDir: string
    checkoutPath: string
    expectedCheckoutPath: string
  }

  async function setupSeparateRepo(
    gitDirName: string,
    storeFolderName = 'git-store'
  ): Promise<SeparateRepoFixture> {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-sep-head-watch-')))
    roots.push(root)
    testState.dir = join(root, 'profile-state')
    await mkdir(testState.dir, { recursive: true })
    const commonDir = join(root, storeFolderName, gitDirName)
    const checkoutPath = join(root, 'checkout')
    await mkdir(join(commonDir, 'refs', 'heads'), { recursive: true })
    await mkdir(checkoutPath, { recursive: true })
    await writeFile(join(commonDir, 'HEAD'), 'ref: refs/heads/main\n')
    await writeFile(join(commonDir, 'refs', 'heads', 'main'), `${OID_A}\n`)
    await writeFile(join(checkoutPath, '.git'), `gitdir: ${expectedListedPath(commonDir)}\n`)
    return {
      root,
      commonDir,
      checkoutPath,
      expectedCheckoutPath: expectedListedPath(checkoutPath)
    }
  }

  it('attributes classified index and logs/HEAD events to <checkout> for --separate-git-dir <store>/.git', async () => {
    const { commonDir, checkoutPath, expectedCheckoutPath } = await setupSeparateRepo('.git')
    const store = createStore()
    store.addRepo(makeRepo({ id: 'repo-sep', path: checkoutPath, kind: 'git' }))

    const targets = await buildWorktreeBaseDirectoryWatchTargets(store)
    const gitCommonTarget = [...targets.values()].find((target) => target.kind === 'git-common')
    expect(gitCommonTarget?.path).toBe(commonDir)
    expect(gitCommonTarget?.primaryWorktreePath).toBe(expectedCheckoutPath)

    const cache = createWorktreeHeadIdentityCache()
    const initial = await readGitCommonHeadIdentities(
      gitCommonTarget!.path,
      cache,
      FULL_HEAD_IDENTITY_SCOPE,
      gitCommonTarget?.primaryWorktreePath
    )
    expect(initial.identities).toEqual([
      { worktreePath: expectedCheckoutPath, head: OID_A, branch: 'refs/heads/main' }
    ])

    const indexChange = classifyWorktreeBaseChange(gitCommonTarget!, {
      type: 'update',
      path: join(commonDir, 'index')
    })
    expect(cachedWorktreePathsForScope(cache, indexChange.gitStatusScope)).toEqual([
      expectedCheckoutPath
    ])
    expect(allCachedWorktreePaths(cache, true)).toEqual([expectedCheckoutPath])

    await writeFile(join(commonDir, 'refs', 'heads', 'main'), `${OID_B}\n`)
    const headMove = classifyWorktreeBaseChange(gitCommonTarget!, {
      type: 'update',
      path: join(commonDir, 'logs', 'HEAD')
    })
    const updated = await readGitCommonHeadIdentities(
      gitCommonTarget!.path,
      cache,
      headMove.headIdentityScope,
      gitCommonTarget?.primaryWorktreePath
    )
    expect(updated.identities).toEqual([
      { worktreePath: expectedCheckoutPath, head: OID_B, branch: 'refs/heads/main' }
    ])
  })

  it('tracks custom-named and worktrees-parent separate git dirs without attributing linked worktrees as primary', async () => {
    const { root, commonDir, checkoutPath, expectedCheckoutPath } =
      await setupSeparateRepo('custom-gitdir')
    const linkedPath = join(root, 'linked-feat')
    const linkedAdmin = join(commonDir, 'worktrees', 'feat')
    await mkdir(linkedAdmin, { recursive: true })
    await mkdir(linkedPath, { recursive: true })
    await writeFile(join(commonDir, 'refs', 'heads', 'feat'), `${OID_B}\n`)
    await writeFile(join(linkedAdmin, 'HEAD'), 'ref: refs/heads/feat\n')
    await writeFile(join(linkedAdmin, 'commondir'), '../..\n')
    await writeFile(join(linkedAdmin, 'gitdir'), `${join(linkedPath, '.git')}\n`)
    await writeFile(join(linkedPath, '.git'), `gitdir: ${expectedListedPath(linkedAdmin)}\n`)

    const store = createStore()
    store.addRepo(makeRepo({ id: 'repo-linked', path: linkedPath, kind: 'git' }))
    const linkedOnlyTargets = await buildWorktreeBaseDirectoryWatchTargets(store)
    const linkedOnlyTarget = [...linkedOnlyTargets.values()].find(
      (target) => target.kind === 'git-common'
    )
    expect(linkedOnlyTarget?.primaryWorktreePath).toBeUndefined()

    store.addRepo(makeRepo({ id: 'repo-primary', path: checkoutPath, kind: 'git' }))
    const mergedTargets = await buildWorktreeBaseDirectoryWatchTargets(store)
    const mergedTarget = [...mergedTargets.values()].find((target) => target.kind === 'git-common')
    expect(mergedTarget?.primaryWorktreePath).toBe(expectedCheckoutPath)

    const result = await readGitCommonHeadIdentities(
      mergedTarget!.path,
      createWorktreeHeadIdentityCache(),
      FULL_HEAD_IDENTITY_SCOPE,
      mergedTarget?.primaryWorktreePath
    )
    expect(result.identities).toEqual([
      { worktreePath: expectedCheckoutPath, head: OID_A, branch: 'refs/heads/main' },
      { worktreePath: linkedPath, head: OID_B, branch: 'refs/heads/feat' }
    ])

    // A separate git dir directly under a folder named `worktrees` (no `commondir`) stays primary.
    const wtParent = await setupSeparateRepo('.git', 'worktrees')
    const wtParentStore = createStore()
    wtParentStore.addRepo(
      makeRepo({ id: 'repo-wt-parent', path: wtParent.checkoutPath, kind: 'git' })
    )
    const wtParentTargets = await buildWorktreeBaseDirectoryWatchTargets(wtParentStore)
    const wtParentTarget = [...wtParentTargets.values()].find(
      (target) => target.kind === 'git-common'
    )
    expect(wtParentTarget?.path).toBe(wtParent.commonDir)
    expect(wtParentTarget?.primaryWorktreePath).toBe(wtParent.expectedCheckoutPath)
  })

  it.skipIf(process.platform === 'win32')(
    'resolves relative gitdir pointers through a symlinked checkout alias',
    async () => {
      const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-sep-symlink-')))
      roots.push(root)
      testState.dir = join(root, 'profile-state')
      await mkdir(testState.dir, { recursive: true })
      const commonDir = join(root, 'real', 'store', '.git')
      const checkout = join(root, 'real', 'checkout')
      const alias = join(root, 'alias')
      await mkdir(join(commonDir, 'refs', 'heads'), { recursive: true })
      await mkdir(checkout, { recursive: true })
      await writeFile(join(commonDir, 'HEAD'), 'ref: refs/heads/main\n')
      await writeFile(join(commonDir, 'refs', 'heads', 'main'), `${OID_A}\n`)
      await writeFile(join(checkout, '.git'), 'gitdir: ../store/.git\n')
      await symlink(checkout, alias)

      const store = createStore()
      store.addRepo(makeRepo({ id: 'repo-alias', path: alias, kind: 'git' }))
      const targets = await buildWorktreeBaseDirectoryWatchTargets(store)
      const gitCommonTarget = [...targets.values()].find((target) => target.kind === 'git-common')
      expect(gitCommonTarget?.path).toBe(commonDir)
      expect(gitCommonTarget?.primaryWorktreePath).toBe(checkout)
    }
  )
})
