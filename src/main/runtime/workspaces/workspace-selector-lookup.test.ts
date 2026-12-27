// A path: selector must answer any spelling of the checkout it names (#59789 spelling class).
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ResolvedWorktreeCatalog } from './catalog/resolved-worktree-catalog'
import type { RepoWorktreeScans } from './catalog/repo-worktree-scans'
import type { RuntimeResolvedWorktreeCache } from './catalog/runtime-resolved-worktree-cache'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import type { Repo } from '#shared/repository/repo-types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { WorkspaceSelectorLookup } from './workspace-selector-lookup'
import type { ResolvedWorktree } from './catalog/runtime-worktree-path-identity'

// realpath the temp root so registered repo paths are the physical spelling git would report.
let directory: string
let checkout: string
let alias: string
let secondAlias: string

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'orca-selector-lookup-')))
  checkout = join(directory, 'checkout')
  await mkdir(checkout)
  alias = join(directory, 'alias')
  secondAlias = join(directory, 'second-alias')
  await symlink(checkout, alias)
  await symlink(checkout, secondAlias)
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

function repo(path: string, extra: Partial<Repo> = {}): Repo {
  return { id: path, path, displayName: path, badgeColor: '', addedAt: 0, ...extra }
}

function worktreeRow(path: string, hostId?: ExecutionHostId): ResolvedWorktree {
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
    ...(hostId ? { hostId } : {})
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

function lookupForStore(store: RuntimeStore): WorkspaceSelectorLookup {
  return new WorkspaceSelectorLookup(
    {
      getStore: () => store,
      validateExplicitWorktreeId: () => null,
      listResolvedWorktrees: async () => []
    },
    // The selector read paths under test never touch the catalog, scans or cache.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never read by these code paths.
    null as unknown as ResolvedWorktreeCatalog,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never read by these code paths.
    null as unknown as RepoWorktreeScans,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never read by these code paths.
    null as unknown as RuntimeResolvedWorktreeCache
  )
}

function lookupForRepos(repos: Repo[]): WorkspaceSelectorLookup {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: read-only repo rows.
  return lookupForStore({ getRepos: () => repos } as unknown as RuntimeStore)
}

function lookupForFolders(folders: FolderWorkspace[]): WorkspaceSelectorLookup {
  return lookupForStore(
    partialRuntimeStore({
      getRepos: () => [],
      getProjectGroups: () => [],
      getFolderWorkspaces: () => folders
    })
  )
}

function lookupForFoldersAndWorktrees(
  folders: FolderWorkspace[],
  worktrees: ResolvedWorktree[]
): WorkspaceSelectorLookup {
  return new WorkspaceSelectorLookup(
    {
      getStore: () =>
        partialRuntimeStore({
          getRepos: () => [],
          getProjectGroups: () => [],
          getFolderWorkspaces: () => folders
        }),
      validateExplicitWorktreeId: () => null,
      listResolvedWorktrees: async () => worktrees
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never read by these code paths.
    null as unknown as ResolvedWorktreeCatalog,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never read by these code paths.
    null as unknown as RepoWorktreeScans,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never read by these code paths.
    null as unknown as RuntimeResolvedWorktreeCache
  )
}

describe('a path: selector over registered repos', () => {
  it('still resolves the exact physical spelling it always did', async () => {
    const row = repo(checkout)
    await expect(lookupForRepos([row]).resolveRepo(`path:${checkout}`)).resolves.toBe(row)
  })

  it('resolves a symlink alias for a repo registered by its physical spelling', async () => {
    const row = repo(checkout)
    const lookup = lookupForRepos([row])
    await expect(lookup.resolveRepo(`path:${alias}`)).resolves.toBe(row)
    await expect(lookup.resolveRepo(alias)).resolves.toBe(row)
  })

  it('resolves a physical path for a repo registered by an alias spelling', async () => {
    const row = repo(alias)
    await expect(lookupForRepos([row]).resolveRepo(`path:${checkout}`)).resolves.toBe(row)
  })

  it('leaves a repo on another host comparing as written', async () => {
    const lookup = lookupForRepos([repo(checkout, { connectionId: 'build-server' })])
    await expect(lookup.resolveRepo(`path:${alias}`)).rejects.toThrow('repo_not_found')
  })

  it('refuses with selector_ambiguous when two local repos share the real path', async () => {
    const lookup = lookupForRepos([repo(checkout), repo(alias)])
    await expect(lookup.resolveRepo(`path:${secondAlias}`)).rejects.toThrow('selector_ambiguous')
  })

  it('does not fold the darwin /tmp alias onto a repo another host owns', async () => {
    // On the host that owns the row, /tmp/x and /private/tmp/x are distinct directories whenever
    // they differ, so its comparison stays lexical — the runtime's fold never rewrites a remote
    // path's identity.
    const row = repo('/private/tmp/orca-remote-fold', { connectionId: 'build-server' })
    await expect(lookupForRepos([row]).resolveRepo('path:/tmp/orca-remote-fold')).rejects.toThrow(
      'repo_not_found'
    )
  })

  it('keeps folding the darwin /tmp alias for a repo this machine owns', async () => {
    const row = repo('/private/tmp/orca-local-fold')
    const resolved = lookupForRepos([row]).resolveRepo('path:/tmp/orca-local-fold')
    await (process.platform === 'darwin'
      ? expect(resolved).resolves.toBe(row)
      : expect(resolved).rejects.toThrow('repo_not_found'))
  })
})

describe('a path: selector over worktree rows', () => {
  it('resolves a symlink alias for a local row registered by its physical spelling', async () => {
    const row = worktreeRow(checkout, 'local')
    await expect(lookupForRepos([]).matchWorktree(`path:${alias}`, [row])).resolves.toBe(row)
  })

  it('leaves a row on another host comparing as written', async () => {
    const row = worktreeRow(checkout, 'ssh:build-server')
    await expect(lookupForRepos([]).matchWorktree(`path:${alias}`, [row])).rejects.toThrow(
      'selector_not_found'
    )
  })

  it('does not fold the darwin /tmp alias onto a row another host owns', async () => {
    const row = worktreeRow('/private/tmp/orca-remote-fold', 'ssh:build-server')
    await expect(
      lookupForRepos([]).matchWorktree('path:/tmp/orca-remote-fold', [row])
    ).rejects.toThrow('selector_not_found')
  })
})

describe('a path: selector over folder workspaces', () => {
  it('resolves a symlink alias for a local folder registered by its physical spelling', async () => {
    const folder = folderWorkspace(checkout)
    const candidate = await lookupForFolders([folder]).resolveWorkspace(`path:${alias}`, {
      matchFolders: true
    })
    expect(candidate).toMatchObject({ kind: 'folder', folder: { folderPath: checkout } })
  })

  it('resolves a physical path for a local folder registered by an alias spelling', async () => {
    const folder = folderWorkspace(alias)
    const candidate = await lookupForFolders([folder]).resolveWorkspace(`path:${checkout}`, {
      matchFolders: true
    })
    expect(candidate).toMatchObject({ kind: 'folder', folder: { folderPath: alias } })
  })

  it('leaves a folder on another host comparing as written', async () => {
    const lookup = lookupForFolders([folderWorkspace(checkout, { executionHostId: 'ssh:box' })])
    await expect(lookup.resolveWorkspace(`path:${alias}`, { matchFolders: true })).rejects.toThrow(
      'selector_not_found'
    )
  })
})

describe('a path: selector across worktrees and folder workspaces', () => {
  it('prefers a worktree exact match over a folder alias match', async () => {
    const row = worktreeRow(checkout, 'local')
    const folder = folderWorkspace(alias)
    const candidate = await lookupForFoldersAndWorktrees([folder], [row]).resolveWorkspace(
      `path:${checkout}`,
      { matchFolders: true }
    )
    expect(candidate).toMatchObject({ kind: 'worktree', worktree: { path: checkout } })
  })

  it('prefers a folder exact match over a worktree alias match', async () => {
    const row = worktreeRow(alias, 'local')
    const folder = folderWorkspace(checkout)
    const candidate = await lookupForFoldersAndWorktrees([folder], [row]).resolveWorkspace(
      `path:${checkout}`,
      { matchFolders: true }
    )
    expect(candidate).toMatchObject({ kind: 'folder', folder: { folderPath: checkout } })
  })
})
