// A path: selector must answer any spelling of the checkout it names (#59789 spelling class).
import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedWorktreeCatalog } from './catalog/resolved-worktree-catalog'
import type { RepoWorktreeScans } from './catalog/repo-worktree-scans'
import type { RuntimeResolvedWorktreeCache } from './catalog/runtime-resolved-worktree-cache'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import type { Repo } from '#shared/repository/repo-types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { WorkspaceSelectorLookup } from './workspace-selector-lookup'
import type { ResolvedWorktree } from './catalog/runtime-worktree-path-identity'

vi.mock('node:fs/promises', async (importActual) => {
  const actual = await importActual<typeof FsPromises>()
  return { ...actual, realpath: vi.fn(actual.realpath) }
})

// realpath the temp root so registered repo paths are the physical spelling git would report.
let directory: string
let checkout: string
let alias: string

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'orca-selector-lookup-')))
  checkout = join(directory, 'checkout')
  await mkdir(checkout)
  alias = join(directory, 'alias')
  await symlink(checkout, alias)
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

function repo(path: string, extra: Partial<Repo> = {}): Repo {
  return { id: path, path, displayName: path, badgeColor: '', addedAt: 0, ...extra }
}

function worktreeRow(
  path: string,
  hostId?: ExecutionHostId,
  extra: Partial<ResolvedWorktree> = {}
): ResolvedWorktree {
  return {
    id: `repo::${path}`,
    repoId: 'repo',
    displayName: path,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedLinearIssueWorkspaceId: null,
    linkedLinearIssueOrganizationUrlKey: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    path,
    head: '',
    branch: 'main',
    isBare: false,
    isMainWorktree: true,
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    git: { path, head: '', branch: 'main', isBare: false, isMainWorktree: true },
    ...(hostId ? { hostId } : {}),
    ...extra
  }
}

function folderWorkspace(
  folderPath: string,
  extra: Partial<FolderWorkspace> = {}
): FolderWorkspace {
  return {
    id: 'folder-1',
    projectGroupId: 'group-1',
    name: 'folder',
    folderPath,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0,
    ...extra
  }
}

function lookupFor(rows: {
  repos?: Repo[]
  folders?: FolderWorkspace[]
  worktrees?: ResolvedWorktree[]
}): WorkspaceSelectorLookup {
  return new WorkspaceSelectorLookup(
    {
      getStore: () =>
        partialRuntimeStore({
          getRepos: () => rows.repos ?? [],
          getProjectGroups: () => [],
          getFolderWorkspaces: () => rows.folders ?? []
        }),
      validateExplicitWorktreeId: () => null,
      listResolvedWorktrees: async () => rows.worktrees ?? []
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never read by these code paths.
    null as unknown as ResolvedWorktreeCatalog,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never read by these code paths.
    null as unknown as RepoWorktreeScans,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never read by these code paths.
    null as unknown as RuntimeResolvedWorktreeCache
  )
}

describe('a path selector naming a symlink alias', () => {
  it('resolves local repos and worktrees at the same real path, but no folder workspace', async () => {
    const row = repo(checkout)
    const worktree = worktreeRow(checkout, 'local')
    await expect(lookupFor({ repos: [row] }).resolveRepo(`path:${alias}`)).resolves.toBe(row)
    await expect(lookupFor({ repos: [row] }).resolveRepo(alias)).resolves.toBe(row)
    await expect(
      lookupFor({ worktrees: [worktree] }).resolveGitWorktree(`path:${alias}`)
    ).resolves.toBe(worktree)
    await expect(
      lookupFor({ folders: [folderWorkspace(checkout)] }).resolveWorkspace(`path:${alias}`, {
        matchFolders: true
      })
    ).rejects.toThrow('selector_not_found')
  })

  it('never selects a row another host owns', async () => {
    const remote = repo(checkout, { connectionId: 'build-server' })
    await expect(lookupFor({ repos: [remote] }).resolveRepo(`path:${alias}`)).rejects.toThrow(
      'repo_not_found'
    )
    await expect(
      lookupFor({ worktrees: [worktreeRow(checkout, 'ssh:build-server')] }).resolveGitWorktree(
        `path:${alias}`
      )
    ).rejects.toThrow('selector_not_found')
  })

  it('never contacts a network host no registered repo uses', async () => {
    vi.mocked(realpath).mockClear()
    for (const path of [
      '\\\\attacker\\share\\checkout',
      '\\\\?\\UNC\\wsl$\\Ubuntu\\..\\..\\attacker\\share'
    ]) {
      const repos = [repo(checkout), repo('\\\\wsl$\\Ubuntu\\home\\checkout')]
      await expect(lookupFor({ repos }).resolveRepo(`path:${path}`)).rejects.toThrow(
        'repo_not_found'
      )
    }
    expect(realpath).not.toHaveBeenCalled()
  })

  it('keeps a folder workspace stored at the alias apart from the checkout behind it', async () => {
    const lookup = lookupFor({
      folders: [folderWorkspace(alias)],
      worktrees: [worktreeRow(checkout, 'local')]
    })
    await expect(
      lookup.resolveWorkspace(`path:${alias}`, { matchFolders: true })
    ).resolves.toMatchObject({ kind: 'folder', folder: { folderPath: alias } })
    await expect(lookup.resolveGitWorktree(`path:${alias}`)).rejects.toThrow('selector_not_found')
  })
})

describe('path selectors for git-anchored Task Folder roots', () => {
  it('resolves a git-anchored Task Folder by its taskFolderRoot, symlink alias, or anchor checkout path', async () => {
    const taskRoot = join(directory, 'task-fix-login')
    const anchorCheckout = join(taskRoot, 'web')
    const taskRootAlias = join(directory, 'task-alias')
    await mkdir(anchorCheckout, { recursive: true })
    await symlink(taskRoot, taskRootAlias)

    const worktree = worktreeRow(anchorCheckout, 'local', { taskFolderRoot: taskRoot })
    const lookup = lookupFor({ worktrees: [worktree] })

    await expect(lookup.resolveGitWorktree(`path:${taskRoot}`)).resolves.toBe(worktree)
    await expect(lookup.resolveGitWorktree(taskRoot)).resolves.toBe(worktree)
    await expect(lookup.resolveGitWorktree(`path:${taskRootAlias}`)).resolves.toBe(worktree)
    await expect(lookup.resolveGitWorktree(`path:${anchorCheckout}`)).resolves.toBe(worktree)
  })

  it('refuses as ambiguous when a Task Folder root collides with another worktree checkout path', async () => {
    const taskRoot = join(directory, 'shared-root')
    const anchorCheckout = join(taskRoot, 'web')
    const mainRepo = repo(taskRoot, { id: 'repo-main' })
    const webRepo = repo(join(directory, 'web-origin'), { id: 'repo-web' })
    const mainWorktree = worktreeRow(taskRoot, 'local', {
      id: `repo-main::${taskRoot}`,
      repoId: 'repo-main'
    })
    const taskFolderWorktree = worktreeRow(anchorCheckout, 'local', {
      id: `repo-web::${anchorCheckout}`,
      repoId: 'repo-web',
      taskFolderRoot: taskRoot
    })
    const lookup = lookupFor({
      repos: [mainRepo, webRepo],
      worktrees: [mainWorktree, taskFolderWorktree]
    })

    await expect(lookup.resolveGitWorktree(`path:${taskRoot}`)).rejects.toThrow(
      'selector_ambiguous'
    )
  })
})
