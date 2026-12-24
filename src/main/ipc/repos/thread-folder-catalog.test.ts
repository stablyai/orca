import { getRepoMainWorktreeId } from '../../../shared/worktree/id'
import { addLocalRepoFromPath } from './local-repo-registration'
import { createLocalProjectRecord } from '../../workspaces/catalog/local-project-record'
import type { Store } from '../../persistence/loading-store/store'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { it, expect } from 'vitest'
import { mkdtemp, rename, rm, symlink, mkdir, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  resolveThreadFolderEntry,
  probeThreadFolder,
  checkThreadFolderVersion,
  threadFolderSnapshot,
  threadRegistrationKind,
  inspectThreadCheckout
} from './thread-folder-catalog'

it('matches unloaded checkout aliases once and refuses ambiguous, archived or private subtrees', async () => {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'thread-catalog-')))
  try {
    const checkout = join(path, 'checkout')
    const alias = join(path, 'alias')
    await mkdir(checkout)
    await symlink(checkout, alias, 'junction')
    const row = { path: alias, workspaceId: 'existing' }
    const file = join(path, 'was-a-folder')
    await writeFile(file, 'file')
    const stale = { path: join(file, 'checkout'), workspaceId: 'stale' }
    expect((await resolveThreadFolderEntry([stale, row], checkout))?.workspaceId).toBe('existing')
    await expect(
      resolveThreadFolderEntry([row, { path: checkout, workspaceId: 'alternate' }], checkout)
    ).rejects.toThrow('thread_folder_ambiguous')
    await expect(resolveThreadFolderEntry([{ ...row, excluded: true }], checkout)).rejects.toThrow(
      'thread_folder_excluded'
    )
    await expect(
      resolveThreadFolderEntry([{ ...row, privateRoot: true }], join(checkout, 'nested'))
    ).rejects.toThrow('thread_folder_excluded')
  } finally {
    await rm(path, { force: true, recursive: true })
  }
})

it.skipIf(process.platform !== 'linux')('keeps byte-distinct Linux folders separate', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'thread-unicode-')))
  try {
    const composed = join(root, 'caf\u00e9')
    const decomposed = join(root, 'cafe\u0301')
    await mkdir(composed)
    await mkdir(decomposed)
    const row = { path: composed, workspaceId: 'first' }
    expect(await resolveThreadFolderEntry([row], decomposed)).toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('cannot turn an ownership refusal or a nested checkout into a folder registration', () => {
  const rootPath = join(tmpdir(), 'checkout')
  const info = { isRepo: true, rootPath, mainRepoPath: null }
  expect(threadRegistrationKind(info, rootPath)).toBe('git')
  expect(threadRegistrationKind({ ...info, isRepo: false }, rootPath)).toBe('folder')
  expect(() => threadRegistrationKind(info, join(rootPath, 'child'))).toThrow()
  expect(() =>
    threadRegistrationKind({ ...info, isRepo: false, ownershipError: 'unsafe' }, rootPath)
  ).toThrow()
})

it('distinguishes a folder and Git checkout, refusing a damaged marker instead of registering it', async () => {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'thread-checkout-')))
  try {
    expect((await inspectThreadCheckout(path)).isRepo).toBe(false)
    await writeFile(join(path, '.git'), 'unreadable marker')
    await expect(inspectThreadCheckout(path)).rejects.toThrow('thread_folder_unavailable')
    await rm(join(path, '.git'))
    await gitExecFileAsync(['init', '--quiet'], { cwd: path, hostGit: true })
    expect(await inspectThreadCheckout(path)).toEqual({
      isRepo: true,
      rootPath: path,
      mainRepoPath: null
    })
  } finally {
    await rm(path, { force: true, recursive: true })
  }
})

it('does not reuse a parent after the nested checkout disappears during confirmation', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'thread-parent-')))
  try {
    const nested = join(root, 'nested')
    await mkdir(nested)
    for (const cwd of [root, nested]) {
      await gitExecFileAsync(['init', '--quiet'], { cwd, hostGit: true })
    }
    const identity = async () => threadRegistrationKind(await inspectThreadCheckout(nested), nested)
    expect(await identity()).toBe('git')
    await rename(join(nested, '.git'), join(root, 'removed'))
    await expect(identity().then((kind) => checkThreadFolderVersion('git', kind))).rejects.toThrow()
  } finally {
    await rm(root, { force: true, recursive: true })
  }
})

it('refuses a concurrently published project between confirmation and the synchronous add', async () => {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'thread-race-')))
  try {
    const project = createLocalProjectRecord({ path, displayName: 'winner', kind: 'folder' })
    const rows: (typeof project)[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a folder-only catalog has no pending bots, groups or worktrees.
    const store = {
      getRepos: () => rows,
      getBots: () => [],
      getFolderWorkspaces: () => [],
      getProjectGroups: () => [],
      getAllWorktreeMeta: () => ({}),
      addRepo: (row: typeof project) => rows.push(row)
    } as unknown as Store
    const version = () => threadFolderSnapshot(store, []).generation
    const original = version()
    const request = addLocalRepoFromPath(store, path, 'folder', undefined, {
      beforeRegister: async () => {
        rows.push(project)
        return () => checkThreadFolderVersion(original, version())
      }
    })
    await expect(request).rejects.toThrow('thread_folder_changed')
    expect(rows).toEqual([project])
  } finally {
    await rm(path, { recursive: true, force: true })
  }
})

it('reuses a registered folder exactly even when its parent checkout tracks its files', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'thread-tracked-folder-')))
  try {
    const path = join(root, 'module')
    await mkdir(path)
    await writeFile(join(path, 'file.txt'), 'tracked')
    const git = (args: string[]) => gitExecFileAsync(args, { cwd: root, hostGit: true })
    await git(['init', '--quiet'])
    await git(['add', 'module/file.txt'])
    await git([
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'track module'
    ])
    const parent = createLocalProjectRecord({ path: root, displayName: 'parent', kind: 'git' })
    const folder = createLocalProjectRecord({ path, displayName: 'module', kind: 'folder' })
    const repos = [parent, folder]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the read-only catalog is required for this exact-match probe.
    const store = {
      getRepos: () => repos,
      getBots: () => [],
      getProjectGroups: () => [],
      getFolderWorkspaces: () => [],
      getAllWorktreeMeta: () => ({})
    } as unknown as Store
    expect((await inspectThreadCheckout(path)).rootPath).toBe(root)
    expect(await probeThreadFolder(store, path, [])).toMatchObject({
      repoId: folder.id,
      workspaceId: getRepoMainWorktreeId(folder),
      kind: 'folder'
    })
    expect(repos).toEqual([parent, folder])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
