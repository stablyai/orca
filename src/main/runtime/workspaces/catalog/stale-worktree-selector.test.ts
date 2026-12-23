// A `path:` or `id:` lookup that misses reusable rows, against real Git and a real runtime.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import files, { chmod, mkdir, mkdtemp, open, realpath, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { _resetWorktreeScanCacheForTests } from '../../../git/worktrees/catalog/worktree-scan-cache'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { forgetWorktreeCatalogForRepo } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { findLocalCheckoutOwner } from './local-checkout-owner'
import { runtimePathsEqual } from './runtime-worktree-path-identity'

const DIRECTORY_LINK = process.platform === 'win32' ? 'junction' : 'dir'
const readsIgnoreFileModes = process.platform === 'win32' || process.getuid?.() === 0

let root: string
let repos: Repo[]
let runtime: OrcaRuntimeService

beforeEach(async () => {
  // Git lists real paths; the macOS temp dir is reached through a link.
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-wt-selector-')))
  repos = []
  runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getRepos: () => repos,
      getRepo: (id) => repos.find((repo) => repo.id === id),
      setWorktreeMeta: (_target, patch) => mergeWorktreeMetaForWrite(undefined, patch)
    })
  )
})

afterEach(async () => {
  for (const repo of repos) {
    forgetWorktreeCatalogForRepo(repo.id)
  }
  setWorktreeCatalogRouteResolver(null)
  _resetWorktreeScanCacheForTests()
  await removeTempDirs([root])
})

const inRoot = (name: string): string => path.join(root, name)

async function git(...args: string[]): Promise<void> {
  await gitExecFileAsync(args, { cwd: root })
}

async function initRepo(name: string): Promise<string> {
  const repoPath = inRoot(name)
  await git('init', '--quiet', repoPath)
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com']
  const unhooked = ['-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${inRoot('no-hooks')}`]
  await git('-C', repoPath, ...identity, ...unhooked, 'commit', '-q', '--allow-empty', '-m', 'base')
  return repoPath
}

function register(id: string, repoPath: string): Repo {
  const repo: Repo = {
    id,
    path: repoPath,
    displayName: id,
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git'
  }
  repos.push(repo)
  return repo
}

async function expectResolves(selector: string, checkoutPath: string): Promise<void> {
  const { path: resolved } = await runtime.showManagedWorktree(selector)
  expect(runtimePathsEqual(resolved, checkoutPath)).toBe(true)
}

async function expectNotFound(selector: string): Promise<void> {
  await expect(runtime.showManagedWorktree(selector)).rejects.toThrow(/^selector_not_found$/)
}

it('resolves checkouts made with git worktree add while the last scan is still reusable', async () => {
  const main = await initRepo('repo')
  register('repo', main)
  await expectResolves(`path:${main}`, main)

  await git('-C', main, 'worktree', 'add', '-q', inRoot('by-path'))
  await expectResolves(`path:${inRoot('by-path')}`, inRoot('by-path'))
  await git('-C', main, 'worktree', 'add', '-q', inRoot('by-id'))
  await expectResolves(`id:repo::${inRoot('by-id')}`, inRoot('by-id'))
})

// A sandboxed plugin panel can supply an id, and on Windows reading a UNC path contacts its host.
it('never reads the path an id: selector supplies', async () => {
  const main = await initRepo('repo')
  register('repo', main)
  await expectResolves(`path:${main}`, main)
  await git('-C', main, 'worktree', 'add', '-q', inRoot('feature'))

  const calls = [
    ...(['access', 'lstat', 'open', 'opendir', 'readdir', 'readFile', 'stat'] as const).flatMap(
      (name) => [vi.spyOn(files, name), vi.spyOn(fs, name), vi.spyOn(fs, `${name}Sync`)]
    ),
    ...(['readlink', 'realpath'] as const).map((name) => vi.spyOn(files, name)),
    vi.spyOn(fs, 'existsSync'),
    vi.spyOn(fs.realpathSync, 'native')
  ]
  syncBuiltinESMExports()
  try {
    await expectNotFound(`id:repo::${inRoot('supplied')}`)
    await expectNotFound('id:repo::\\\\supplied\\share\\checkout')
    await expectNotFound('id:repo:://supplied/share/checkout')
    const read: string[] = []
    for (const { mock } of calls) {
      for (const [target] of mock.calls) {
        read.push(String(target))
      }
    }
    expect(read.filter((target) => target.includes('supplied'))).toEqual([])
    expect(read).toContain(path.join(main, '.git', 'worktrees', 'feature', 'gitdir'))
  } finally {
    vi.restoreAllMocks()
    syncBuiltinESMExports()
  }
})

it.skipIf(readsIgnoreFileModes)(
  'keeps the selector error and finds other checkouts beside an unreadable repo',
  async () => {
    const main = await initRepo('repo')
    const locked = await initRepo('locked')
    const unregistered = await initRepo('unregistered')
    register('locked', locked)
    register('repo', main)
    await expectResolves(`path:${main}`, main)
    await git('-C', main, 'worktree', 'add', '-q', inRoot('feature'))
    await chmod(locked, 0o000)
    try {
      await expectNotFound(`path:${inRoot('missing')}`)
      await expectNotFound(`path:${unregistered}`)
      await expectNotFound(`path:${path.join(locked, 'inside')}`)
      await expectResolves(`path:${inRoot('feature')}`, inRoot('feature'))
    } finally {
      await chmod(locked, 0o755)
    }
  }
)

it('keeps known worktrees when the rescan fails', async () => {
  const main = await initRepo('repo')
  register('repo', main)
  await git('-C', main, 'worktree', 'add', '-q', inRoot('known'))
  await expectResolves(`path:${main}`, main)
  await git('-C', main, 'worktree', 'add', '-q', inRoot('feature'))
  await writeFile(path.join(main, '.git', 'config'), '[broken')

  await expectNotFound(`path:${inRoot('feature')}`)
  await expectResolves(`path:${inRoot('known')}`, inRoot('known'))
  await expectResolves(`id:repo::${main}`, main)
})

it('matches a repo registered through a link', async () => {
  const main = await initRepo('repo')
  await symlink(main, inRoot('linked'), DIRECTORY_LINK)
  register('repo', inRoot('linked'))
  await expectNotFound(`path:${inRoot('feature')}`)
  await git('-C', main, 'worktree', 'add', '-q', inRoot('feature'))
  await expectResolves(`path:${inRoot('feature')}`, inRoot('feature'))
})

it.skipIf(process.platform === 'win32')(
  'finds the owner past a repo whose drive hangs',
  async () => {
    const main = await initRepo('repo')
    await git('-C', main, 'worktree', 'add', '-q', inRoot('feature'))
    await symlink(main, inRoot('linked'), DIRECTORY_LINK)
    // Opening a pipe nobody writes blocks a pool thread, as a read on a dead mount does.
    const pipe = path.join(inRoot('hung'), '.git', 'commondir')
    await mkdir(path.dirname(pipe), { recursive: true })
    await promisify(execFile)('mkfifo', [pipe])
    const hung = register('hung', inRoot('hung'))
    const linked = register('linked', inRoot('linked'))
    try {
      const checkout = { repoId: null, path: inRoot('feature') }
      expect(await findLocalCheckoutOwner(checkout, [hung, linked])).toBe(linked)
    } finally {
      await (await open(pipe, 'w')).close()
    }
  }
)
