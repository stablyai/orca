import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Project, ProjectHostSetup } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import { materializeFolderTaskFolder, persistFolderWorkspace } from './perforce-copy-companions'

const tempDirs: string[] = []

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

function repo(id: string, repoPath: string, kind: Repo['kind']): Repo {
  return { id, path: repoPath, displayName: id, badgeColor: '#000000', addedAt: 0, kind }
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

it('rolls back the companions, the TaskFolder and the copy when the workspace cannot be saved', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-copy-companions-')))
  tempDirs.push(root)
  const webPath = path.join(root, 'web')
  await fs.mkdir(webPath)
  git(webPath, 'init', '-b', 'main')
  git(
    webPath,
    '-c',
    'user.email=t@orca.local',
    '-c',
    'user.name=t',
    'commit',
    '--allow-empty',
    '-m',
    'init'
  )
  const copyPath = path.join(root, 'game.wt', 'copy-1')
  await fs.mkdir(copyPath, { recursive: true })
  const game = repo('game', path.join(root, 'game'), 'folder')
  const web = repo('web', webPath, 'git')
  const project: Project = {
    id: 'proj',
    displayName: 'Game',
    badgeColor: '#000000',
    members: [{ id: 'm-web', kind: 'git', displayName: 'web', repoId: 'web' }],
    sourceRepoIds: ['game'],
    createdAt: 0,
    updatedAt: 0
  }
  const setup: ProjectHostSetup = {
    id: 'setup',
    projectId: 'proj',
    hostId: 'local',
    repoId: 'game',
    path: game.path,
    displayName: 'game',
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 0,
    updatedAt: 0
  }
  const store = {
    getProjectHostSetups: () => [setup],
    getProjects: () => [project],
    getRepos: () => [game, web],
    getRepo: (id: string) => [game, web].find((candidate) => candidate.id === id)
  }
  const copy = {
    worktreePath: copyPath,
    discard: vi.fn(async () => fs.rm(copyPath, { recursive: true }))
  }

  const taskFolder = await materializeFolderTaskFolder(copy, {
    store,
    repo: game,
    settings: {
      workspaceDir: path.join(root, 'workspaces'),
      nestWorkspaces: false,
      branchPrefix: 'none'
    },
    requestedName: 'feature',
    fallbackId: 'abc'
  })
  if (!taskFolder) {
    throw new Error('expected companions for a multi-member project')
  }
  const taskRoot = taskFolder.taskFolderRoot
  expect((await fs.lstat(path.join(taskRoot, 'game'))).isSymbolicLink()).toBe(true)
  await fs.access(path.join(taskRoot, 'web', '.git'))

  await expect(
    persistFolderWorkspace(copy, taskFolder, () => {
      throw new Error('store full')
    })
  ).rejects.toThrow('store full')

  expect(copy.discard).toHaveBeenCalledOnce()
  await expect(fs.lstat(taskRoot)).rejects.toMatchObject({ code: 'ENOENT' })
  const worktrees = execFileSync('git', ['worktree', 'list'], { cwd: webPath, encoding: 'utf8' })
  expect(worktrees).not.toContain(path.basename(taskRoot))
})
