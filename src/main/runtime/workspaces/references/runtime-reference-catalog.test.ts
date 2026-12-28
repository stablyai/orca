import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { listReferenceWorkspaces, selectReferenceWorkspace } from './runtime-reference-catalog'

const WEB_REPO: Repo = {
  id: 'repo-web',
  path: '/repos/web',
  displayName: 'web',
  badgeColor: 'blue',
  addedAt: 1,
  kind: 'git'
}

const PARENT_FOLDER_REPO: Repo = {
  id: 'repo-tasks',
  path: '/tasks',
  displayName: 'tasks',
  badgeColor: 'gray',
  addedAt: 2,
  kind: 'folder'
}

function worktreeMeta(overrides: Partial<WorktreeMeta> = {}): WorktreeMeta {
  return {
    instanceId: 'uuid-task-1',
    hostId: 'local',
    displayName: 'fix-login',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

describe('runtime-reference-catalog selectors for git-anchored Task Folders', () => {
  const taskFolderRoot = '/tasks/fix-login'
  const anchorCheckout = '/tasks/fix-login/web'
  const taskWorktreeId = `repo-web::${anchorCheckout}`
  const issueUrl = 'https://github.com/acme/web/issues/42'

  it('resolves current and path selectors from the Task Folder root, companion repo, and anchor checkout', () => {
    const metadata: Record<string, WorktreeMeta> = {
      [taskWorktreeId]: worktreeMeta({
        taskFolderRoot,
        linkedItems: [{ provider: 'github', type: 'issue', number: 42, url: issueUrl }]
      }),
      'repo-tasks::/tasks': worktreeMeta({
        instanceId: 'uuid-parent',
        displayName: 'tasks'
      })
    }
    const store = partialRuntimeStore({
      getRepos: () => [WEB_REPO, PARENT_FOLDER_REPO],
      getAllWorktreeMeta: () => metadata,
      getProjectGroups: () => [],
      getFolderWorkspaces: () => []
    })

    const rows = listReferenceWorkspaces(store)
    const selectedFromRoot = selectReferenceWorkspace(rows, 'current', taskFolderRoot)
    const selectedFromCompanion = selectReferenceWorkspace(
      rows,
      'current',
      '/tasks/fix-login/api/src'
    )
    const selectedFromAnchor = selectReferenceWorkspace(rows, 'current', '/tasks/fix-login/web/src')
    const selectedFromSiblingPrefix = selectReferenceWorkspace(
      rows,
      'current',
      '/tasks/fix-login-other'
    )
    const selectedByRootPath = selectReferenceWorkspace(rows, `path:${taskFolderRoot}`)
    const selectedByBareRoot = selectReferenceWorkspace(rows, taskFolderRoot)
    const selectedByAnchorPath = selectReferenceWorkspace(rows, `path:${anchorCheckout}`)

    expect(selectedFromRoot.id).toBe(taskWorktreeId)
    expect(selectedFromCompanion.id).toBe(taskWorktreeId)
    expect(selectedFromAnchor.id).toBe(taskWorktreeId)
    expect(selectedFromSiblingPrefix.id).toBe('repo-tasks::/tasks')
    expect(selectedByRootPath.id).toBe(taskWorktreeId)
    expect(selectedByBareRoot.id).toBe(taskWorktreeId)
    expect(selectedByAnchorPath.id).toBe(taskWorktreeId)
    // Keep anchor checkout as the canonical row path while resolving taskFolderRoot.
    expect(selectedFromRoot.path).toBe(anchorCheckout)
  })

  it('matches a WSL Linux path selector against a git-anchored Task Folder root', () => {
    const wslRoot = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\tasks\\fix-login'
    const wslAnchor = `${wslRoot}\\web`
    const wslRepo: Repo = {
      ...WEB_REPO,
      id: 'repo-wsl-web',
      path: '\\\\wsl.localhost\\Ubuntu\\home\\alice\\repos\\web'
    }
    const id = `${wslRepo.id}::${wslAnchor}`
    const store = partialRuntimeStore({
      getRepos: () => [wslRepo],
      getAllWorktreeMeta: () => ({
        [id]: worktreeMeta({ taskFolderRoot: wslRoot })
      }),
      getProjectGroups: () => [],
      getFolderWorkspaces: () => []
    })

    const rows = listReferenceWorkspaces(store)
    expect(
      selectReferenceWorkspace(rows, 'path:/home/alice/tasks/fix-login', `${wslRoot}\\api`).id
    ).toBe(id)
  })

  it('refuses as ambiguous when a Task Folder root collides with another worktree path', () => {
    const otherRepo: Repo = {
      id: 'repo-other',
      path: taskFolderRoot,
      displayName: 'other',
      badgeColor: 'green',
      addedAt: 3,
      kind: 'git'
    }
    const store = partialRuntimeStore({
      getRepos: () => [WEB_REPO, otherRepo],
      getAllWorktreeMeta: () => ({
        [taskWorktreeId]: worktreeMeta({ taskFolderRoot }),
        [`repo-other::${taskFolderRoot}`]: worktreeMeta({
          instanceId: 'uuid-other',
          displayName: 'other'
        })
      }),
      getProjectGroups: () => [],
      getFolderWorkspaces: () => []
    })

    const rows = listReferenceWorkspaces(store)
    expect(() => selectReferenceWorkspace(rows, 'current', taskFolderRoot)).toThrow(
      'selector_ambiguous'
    )
    expect(() => selectReferenceWorkspace(rows, `path:${taskFolderRoot}`)).toThrow(
      'selector_ambiguous'
    )
  })

  it('lists, finds, and shows a git-anchored Task Folder via OrcaRuntimeService from its Task Folder root', async () => {
    const tempDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-ref-task-folder-')))
    try {
      const repoPath = join(tempDir, 'web')
      const liveTaskRoot = join(tempDir, 'tasks', 'fix-login')
      const liveAnchor = join(liveTaskRoot, 'web')
      const liveCompanion = join(liveTaskRoot, 'api')
      await mkdir(repoPath, { recursive: true })
      await mkdir(liveCompanion, { recursive: true })

      const git = (args: string[]): void => {
        execFileSync('git', args, { cwd: repoPath, stdio: 'ignore' })
      }
      git(['init', '-b', 'main'])
      git(['config', 'user.email', 'test@example.com'])
      git(['config', 'user.name', 'Test User'])
      await writeFile(join(repoPath, 'README.md'), 'hello\n', 'utf8')
      git(['add', 'README.md'])
      git(['commit', '-m', 'init'])
      git(['worktree', 'add', '-b', 'feat/fix-login', liveAnchor])

      const liveRepo: Repo = { ...WEB_REPO, path: repoPath }
      const liveWorktreeId = `${liveRepo.id}::${liveAnchor}`
      const metadata: Record<string, WorktreeMeta> = {
        [liveWorktreeId]: worktreeMeta({
          taskFolderRoot: liveTaskRoot,
          linkedItems: [{ provider: 'github', type: 'issue', number: 42, url: issueUrl }]
        })
      }
      const runtime = new OrcaRuntimeService(
        partialRuntimeStore({
          getProjectGroups: () => [],
          getProjects: () => [],
          getRepos: () => [liveRepo],
          getRepo: (id) => (id === liveRepo.id ? liveRepo : undefined),
          getAllWorktreeMeta: () => metadata,
          getWorktreeMeta: (id) => metadata[id],
          setWorktreeMeta: (target, updates) => {
            metadata[target.id] = {
              ...(metadata[target.id] ?? worktreeMeta({ instanceId: target.id })),
              ...updates
            }
            return metadata[target.id]
          },
          getFolderWorkspaces: () => []
        })
      )

      const listed = await runtime.parts.catalog.listWorkspaceReferences('current', liveTaskRoot)
      expect(listed.worktree.id).toBe(liveWorktreeId)
      expect(listed.references.map((item) => item.url)).toEqual([issueUrl])

      const found = await runtime.parts.catalog.findWorkspaceReferences({
        query: issueUrl,
        worktree: 'current',
        cwd: liveCompanion
      })
      expect(found.matches).toHaveLength(1)
      expect(found.matches[0]?.workspace.id).toBe(liveWorktreeId)

      const shown = await runtime.parts.catalog.showManagedWorktree(`path:${liveTaskRoot}`)
      expect(shown.id).toBe(liveWorktreeId)
      expect(shown.taskFolderRoot).toBe(liveTaskRoot)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})
