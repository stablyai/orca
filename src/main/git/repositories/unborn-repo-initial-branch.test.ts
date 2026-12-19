import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  formatUnbornRepoCreateError,
  parseUnbornRepoCreateError
} from '../../../shared/worktree/creation/unborn-repo-error'
import { materializePlainFolderTaskFolder } from '../../runtime/workspaces/task-folder/plain-folder-task-folder'
import { createInitialBranchForRepo } from '../../workspaces/creation/worktree-initial-branch'
import { createInitialBranchCommit, probeUnbornGitRepo } from './unborn-repo-initial-branch'

const tempDirs: string[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (
      [
        'GIT_DIR',
        'GIT_WORK_TREE',
        'GIT_COMMON_DIR',
        'GIT_INDEX_FILE',
        'GIT_OBJECT_DIRECTORY',
        'GIT_ALTERNATE_OBJECT_DIRECTORIES',
        'GIT_PREFIX'
      ].includes(key.toUpperCase())
    ) {
      delete env[key]
    }
  }
  return env
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    env: cleanGitEnv(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

function initUnbornRepo(repoPath: string, branch = 'main'): void {
  git(repoPath, 'init', '-b', branch)
  git(repoPath, 'config', 'user.email', 'test@orca.local')
  git(repoPath, 'config', 'user.name', 'Orca Test')
  git(repoPath, 'config', 'commit.gpgsign', 'false')
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
})

describe('unborn-repo-initial-branch', () => {
  it('creates a hook-free empty root commit atomically without committing staged or untracked files', async () => {
    const repoPath = await createTempDir('orca-unborn-repo-')
    initUnbornRepo(repoPath, 'main')
    await fs.writeFile(path.join(repoPath, 'staged.txt'), 'keep staged\n', 'utf8')
    await fs.writeFile(path.join(repoPath, 'untracked.txt'), 'keep untracked\n', 'utf8')
    git(repoPath, 'add', 'staged.txt')
    // Commit and ref-transaction hooks must never run during initial-branch creation.
    const hooksDir = path.join(repoPath, '.git', 'hooks')
    await fs.mkdir(hooksDir, { recursive: true })
    await fs.writeFile(path.join(hooksDir, 'pre-commit'), '#!/bin/sh\ngit add untracked.txt\n', {
      encoding: 'utf8',
      mode: 0o755
    })
    await fs.writeFile(path.join(hooksDir, 'reference-transaction'), '#!/bin/sh\nexit 1\n', {
      encoding: 'utf8',
      mode: 0o755
    })

    expect(await probeUnbornGitRepo(repoPath)).toEqual({ branchName: 'main' })

    const results = await Promise.all([
      createInitialBranchCommit(repoPath),
      createInitialBranchCommit(repoPath)
    ])
    expect(results.filter((r) => r.created)).toEqual([{ created: true, branchName: 'main' }])
    expect(results.filter((r) => !r.created)).toEqual([{ created: false, branchName: null }])
    expect(await probeUnbornGitRepo(repoPath)).toBeNull()

    // Exactly one empty root commit exists while staged and untracked files remain untouched.
    expect(git(repoPath, 'rev-list', '--count', 'HEAD')).toBe('1')
    expect(git(repoPath, 'ls-tree', '--name-only', 'HEAD')).toBe('')
    expect(git(repoPath, 'status', '--porcelain')).toBe('A  staged.txt\n?? untracked.txt')
  })

  it('rejects an unborn multi-repo member cleanly instead of hitting git --orphan/--track, then materializes after creating the initial branch', async () => {
    const parentRoot = await createTempDir('orca-unborn-plain-parent-')
    const taskParent = await createTempDir('orca-unborn-plain-task-')
    const repoPath = path.join(parentRoot, 'empty-service')
    await fs.mkdir(repoPath, { recursive: true })
    initUnbornRepo(repoPath, 'main')

    const plan = {
      projectId: 'proj-unborn',
      anchor: {
        memberId: 'member-anchor',
        displayName: 'workspace-root',
        kind: 'folder' as const,
        sourcePath: parentRoot,
        segment: 'workspace-root'
      },
      companions: [
        {
          memberId: 'member-empty',
          displayName: 'empty-service',
          kind: 'git' as const,
          sourcePath: repoPath,
          segment: 'empty-service'
        }
      ]
    }

    await expect(
      materializePlainFolderTaskFolder({
        plan,
        taskRootPath: path.join(taskParent, 'attempt-1'),
        branchName: 'feat/first'
      })
    ).rejects.toThrow(
      'Repository "empty-service" has no commits yet (unborn branch "main"). Create an initial commit first, then try again.'
    )

    expect(await createInitialBranchCommit(repoPath)).toEqual({
      created: true,
      branchName: 'main'
    })

    const materialized = await materializePlainFolderTaskFolder({
      plan,
      taskRootPath: path.join(taskParent, 'attempt-2'),
      branchName: 'feat/first'
    })
    expect(materialized.members).toHaveLength(1)
    expect(
      git(path.join(taskParent, 'attempt-2', 'empty-service'), 'rev-parse', '--abbrev-ref', 'HEAD')
    ).toBe('feat/first')
  })

  it('initializes only the selected unborn Git member in a plain-folder multi-repo project and rejects nonlocal owners', async () => {
    const parentRoot = await createTempDir('orca-unborn-scope-')
    const selectedPath = path.join(parentRoot, 'empty-a')
    const unselectedPath = path.join(parentRoot, 'empty-b')
    await fs.mkdir(selectedPath, { recursive: true })
    await fs.mkdir(unselectedPath, { recursive: true })
    initUnbornRepo(selectedPath, 'main')
    initUnbornRepo(unselectedPath, 'main')

    const anchorRepo = {
      id: 'repo-anchor',
      path: parentRoot,
      displayName: 'workspace-root',
      badgeColor: '#000',
      addedAt: 0,
      kind: 'folder' as const
    }
    const store = {
      getRepo: (id: string) => (id === anchorRepo.id ? anchorRepo : undefined),
      getRepos: () => [anchorRepo],
      getProjects: () => [
        {
          id: 'proj-1',
          displayName: 'workspace-root',
          badgeColor: '#000',
          sourceRepoIds: [],
          members: [
            {
              id: 'm-a',
              displayName: 'empty-a',
              kind: 'git' as const,
              sourcePath: selectedPath,
              sourceHostId: 'local' as const
            },
            {
              id: 'm-b',
              displayName: 'empty-b',
              kind: 'git' as const,
              sourcePath: unselectedPath,
              sourceHostId: 'local' as const
            }
          ],
          createdAt: 0,
          updatedAt: 0
        }
      ],
      getProjectHostSetups: () => [
        {
          id: 'setup-1',
          projectId: 'proj-1',
          repoId: anchorRepo.id,
          hostId: 'local' as const,
          path: parentRoot,
          displayName: 'workspace-root',
          setupState: 'ready' as const,
          setupMethod: 'imported-existing-folder' as const,
          createdAt: 0,
          updatedAt: 0
        }
      ]
    }

    const result = await createInitialBranchForRepo(store, anchorRepo, ['m-a'])
    expect(result).toEqual({ initializedCount: 1, branchNames: ['main'] })
    expect(await probeUnbornGitRepo(selectedPath)).toBeNull()
    expect(await probeUnbornGitRepo(unselectedPath)).toEqual({ branchName: 'main' })

    const remoteRepo = {
      ...anchorRepo,
      id: 'repo-remote',
      path: unselectedPath,
      kind: 'git' as const,
      executionHostId: 'runtime:remote-1' as const
    }
    await expect(createInitialBranchForRepo(store, remoteRepo)).rejects.toThrow()
    expect(await probeUnbornGitRepo(unselectedPath)).toEqual({ branchName: 'main' })
  })

  it('round-trips quoted repository and branch names through the unborn-repo error codec', () => {
    const encoded = formatUnbornRepoCreateError('feature/"draft"', 'API "demo"')
    expect(parseUnbornRepoCreateError(encoded)).toEqual({
      repoName: 'API "demo"',
      branchName: 'feature/"draft"'
    })
  })
})
