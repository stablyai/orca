// Real Git: the registered-root guard against ancestor repositories behind empty mount directories.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rename, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { WorktreeCatalogUnavailableError } from '../../../shared/worktree/catalog/worktree-catalog-availability'
import {
  areWorktreePathsEqual,
  dedupeWorktreesByPath,
  gitListingDrivePathSpelling
} from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  isUnavailableWorktreeCatalogRoot,
  listRegisteredWorktreeCatalog
} from './worktree-catalog-scan-availability'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let scratch = ''

// Git prints forward slashes on Windows, so compare parsed paths.
async function listsWorktree(registered: string, worktreePath: string): Promise<boolean> {
  return (await listRegisteredWorktreeCatalog(registered)).some((row) =>
    areWorktreePathsEqual(row.path, worktreePath)
  )
}

async function git(cwd: string, ...args: string[]): Promise<void> {
  await execFileAsync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
    { cwd }
  )
}

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-catalog-root-')))
})

afterEach(async () => {
  await removeTree(scratch)
})

it('accepts a bare-store project registered at its root or its worktrees folder (#56444)', async () => {
  const project = join(scratch, 'project')
  const seed = join(scratch, 'seed')
  await git(scratch, 'init', '-q', '--bare', join(project, '.bare'))
  await writeFile(join(project, '.git'), 'gitdir: ./.bare\n')
  await git(scratch, 'clone', '-q', join(project, '.bare'), seed)
  await git(seed, 'commit', '--allow-empty', '-qm', 'seed')
  await git(seed, 'push', '-q', 'origin', 'HEAD:main')
  // Before any worktree sits in wt/, the project root is proven by its .bare store, while an empty
  // sibling folder (such as an unmounted volume directly inside project/) must be rejected.
  await mkdir(join(project, 'wt'))
  await mkdir(join(project, 'mount'))
  const outside = join(scratch, 'outside')
  await git(project, 'worktree', 'add', '-q', '-b', 'outside', outside, 'main')
  expect(await listsWorktree(project, outside)).toBe(true)
  await expect(listRegisteredWorktreeCatalog(join(project, 'mount'))).rejects.toBeInstanceOf(
    WorktreeCatalogUnavailableError
  )
  await git(project, 'worktree', 'add', '-q', join('wt', 'main'), 'main')
  // Outside the project's parent, so only the realpath fallback can tie the link to the project.
  await mkdir(join(scratch, 'links'))
  const link = join(scratch, 'links', 'linked-wt')
  await symlink(join(project, 'wt'), link, 'junction')

  for (const registered of [join(project, 'wt'), project, link]) {
    expect(await listsWorktree(registered, join(project, 'wt', 'main'))).toBe(true)
  }
  // Empty mounts must be rejected whether directly inside the bare-store project or nested deeper.
  await mkdir(join(project, 'wt', 'mount'))
  for (const emptyMount of [join(project, 'mount'), join(project, 'wt', 'mount')]) {
    await expect(listRegisteredWorktreeCatalog(emptyMount)).rejects.toBeInstanceOf(
      WorktreeCatalogUnavailableError
    )
  }
})

it('lists external checkouts only while their bare store is available', async () => {
  const project = join(scratch, 'projects', 'project')
  const seed = join(scratch, 'seed')
  const store = join(scratch, 'bare.git')
  const offlineStore = join(scratch, 'offline.git')
  const checkout = join(scratch, 'checkout')
  const offlineCheckout = join(scratch, 'offline-checkout')
  await mkdir(project, { recursive: true })
  await git(scratch, 'init', '-qb', 'main', seed)
  await git(seed, 'commit', '--allow-empty', '-qm', 'seed')
  await git(scratch, 'clone', '-q', '--bare', seed, store)
  await git(store, 'worktree', 'add', '-q', checkout, 'main')
  await git(store, 'worktree', 'add', '-qb', 'another', join(scratch, 'another-checkout'), 'main')
  await writeFile(join(project, '.git'), 'gitdir: ../../bare.git\n')

  expect(await listsWorktree(project, checkout)).toBe(true)

  const mount = join(store, 'empty-mount')
  await mkdir(mount)
  await expect(listRegisteredWorktreeCatalog(mount)).rejects.toBeInstanceOf(
    WorktreeCatalogUnavailableError
  )

  await rename(store, offlineStore)
  await expect(listRegisteredWorktreeCatalog(project)).rejects.toSatisfy(
    isUnavailableWorktreeCatalogRoot
  )
  await rename(offlineStore, store)
  expect(await listsWorktree(project, checkout)).toBe(true)

  await rename(checkout, offlineCheckout)
  await expect(listRegisteredWorktreeCatalog(project)).rejects.toBeInstanceOf(
    WorktreeCatalogUnavailableError
  )
  await rename(offlineCheckout, checkout)
  expect(await listsWorktree(project, checkout)).toBe(true)
})

it('rejects an ancestor repository whose only rows under the empty mount are unproven', async () => {
  const outer = join(scratch, 'outer')
  const mount = join(outer, 'mount')
  await mkdir(outer)
  await git(outer, 'init', '-qb', 'main')
  await git(outer, 'commit', '--allow-empty', '-qm', 'seed')
  // Locked rows skip Git's existence check; unlocked missing rows are reported prunable.
  await git(outer, 'worktree', 'add', '-q', '--lock', '-b', 'locked', join(mount, 'locked'))
  await git(outer, 'worktree', 'add', '-q', '-b', 'stale', join(mount, 'stale'))
  await removeTree(mount)
  await mkdir(mount)

  await expect(listRegisteredWorktreeCatalog(mount)).rejects.toBeInstanceOf(
    WorktreeCatalogUnavailableError
  )
})

it('preserves the registered symlink path for the main worktree after a repository root rename (#76125)', async () => {
  const original = join(scratch, 'original')
  const renamed = join(scratch, 'renamed')
  const expectedMain = gitListingDrivePathSpelling(original)
  await mkdir(original)
  await git(original, 'init', '-qb', 'main')
  await git(original, 'commit', '--allow-empty', '-qm', 'seed')
  await rename(original, renamed)
  await symlink(renamed, original, 'junction')

  const rows = await listRegisteredWorktreeCatalog(original)
  expect(rows).toHaveLength(1)
  expect(rows[0]?.isMainWorktree).toBe(true)
  expect(rows[0]?.path).toBe(expectedMain)
  expect(areWorktreePathsEqual(rows[0].path, renamed)).toBe(false)
})

it('rewrites only the main worktree row when external and nested linked worktrees exist (#76125)', async () => {
  const original = join(scratch, 'repo-original')
  const renamed = join(scratch, 'repo-renamed')
  const externalWt = join(scratch, 'external-wt')
  const nestedWt = join(original, '.worktrees', 'nested')
  const expectedMain = gitListingDrivePathSpelling(original)
  await mkdir(original)
  await git(original, 'init', '-qb', 'main')
  await git(original, 'commit', '--allow-empty', '-qm', 'seed')
  await git(original, 'worktree', 'add', '-q', '-b', 'ext', externalWt)
  await git(original, 'worktree', 'add', '-q', '-b', 'nested', nestedWt)
  await rename(original, renamed)
  await symlink(renamed, original, 'junction')

  const rows = await listRegisteredWorktreeCatalog(original)
  expect(rows).toHaveLength(3)
  expect(dedupeWorktreesByPath(rows)).toHaveLength(3)

  const mainRows = rows.filter((row) => row.isMainWorktree)
  expect(mainRows).toHaveLength(1)
  expect(mainRows[0]?.path).toBe(expectedMain)

  const linkedRows = rows.filter((row) => !row.isMainWorktree)
  expect(linkedRows).toHaveLength(2)
  for (const row of linkedRows) {
    expect(areWorktreePathsEqual(row.path, original)).toBe(false)
  }
  expect(linkedRows.some((row) => areWorktreePathsEqual(row.path, externalWt))).toBe(true)
})
