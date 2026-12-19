import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import {
  materializeCompanionMembersForWorktree,
  type ResolvedWorktreeMember
} from '../../runtime/workspaces/task-folder/project-worktree-companion-members'
import {
  maybeAutoRenameBranchOnFirstWork,
  resetFirstWorkBranchRenameState,
  type FirstWorkBranchRenameDeps
} from './first-work-branch-rename'

vi.mock('../../text-generation/commit-message-text-generation', () => ({
  resolveCommitMessageSettings: () => ({ ok: true, params: { agentId: 'claude' } }),
  generateBranchNameFromContext: async () => ({
    success: true,
    rawOutput: 'add test file',
    slug: 'add-test-file'
  })
}))
vi.mock('./first-work-generation-target', () => ({
  stoppedGenerationDistro: async () => null,
  prepareGenerationTarget: async () => ({ kind: 'ready', target: {} })
}))

const tempDirs: string[] = []

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
}

async function initRepo(repoPath: string): Promise<void> {
  await fs.mkdir(repoPath, { recursive: true })
  git(repoPath, 'init', '-b', 'main')
  git(repoPath, 'config', 'user.email', 'test@orca.local')
  git(repoPath, 'config', 'user.name', 'Orca Test')
  git(repoPath, 'commit', '--allow-empty', '-m', 'init')
}

function member(name: string, sourcePath: string): ResolvedWorktreeMember {
  return { memberId: name, displayName: name, kind: 'git', sourcePath, repoId: name, segment: name }
}

async function createTaskFolder(
  companionNames: string[],
  remoteBasedNames: string[] = [],
  remoteBase = 'main'
) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-first-work-')))
  tempDirs.push(root)
  const names = ['repo-a', ...companionNames]
  await Promise.all(names.map((name) => initRepo(path.join(root, name))))
  for (const name of remoteBasedNames) {
    git(root, 'clone', '-q', '--bare', path.join(root, name), `${name}-origin.git`)
    git(path.join(root, name), 'remote', 'add', 'origin', path.join(root, `${name}-origin.git`))
    git(path.join(root, name), 'push', '-q', 'origin', `main:refs/heads/${remoteBase}`)
    git(path.join(root, name), 'fetch', '-q', 'origin')
  }
  const taskRoot = path.join(root, 'task')
  const anchorCheckout = path.join(taskRoot, 'repo-a')
  git(path.join(root, 'repo-a'), 'worktree', 'add', '-b', 'nautilus', anchorCheckout)
  const materialized = await materializeCompanionMembersForWorktree({
    plan: {
      projectId: 'proj',
      anchor: member('repo-a', path.join(root, 'repo-a')),
      companions: companionNames.map((name) => member(name, path.join(root, name)))
    },
    taskRootPath: taskRoot,
    anchorCheckoutPath: anchorCheckout,
    branchName: 'nautilus',
    memberBaseBranches: Object.fromEntries(remoteBasedNames.map((name) => [name, remoteBase]))
  })
  const meta = { taskFolderRoot: taskRoot, taskFolderMembers: materialized.members }
  const worktreeId = `repo-a::${anchorCheckout}`
  const notifiedRepoIds: string[] = []
  const deps: FirstWorkBranchRenameDeps = {
    readIncarnation: () => 'incarnation-1',
    getSettings: () => ({ autoRenameBranchFromWork: true, branchPrefix: 'none' }),
    getRepo: () => ({
      id: 'repo-a',
      path: path.join(root, 'repo-a'),
      displayName: 'repo-a',
      badgeColor: '#000000',
      addedAt: 0
    }),
    getAgentEnvResolvers: () => undefined,
    getGenerationRuntime: () => ({ kind: 'host' }),
    getCurrentDisplayName: () => undefined,
    canRenameOrcaCreatedBranch: () => true,
    setDisplayName: () => {},
    setRenameError: () => {},
    resolveWorktreeIdForTab: () => undefined,
    onRenamed: (repoId) => notifiedRepoIds.push(repoId),
    getTaskFolder: () => ({ root: meta.taskFolderRoot, members: meta.taskFolderMembers }),
    setTaskFolderMembers: (_id: string, members: TaskFolderMemberCheckout[]) => {
      meta.taskFolderMembers = members
    }
  }
  const rename = () =>
    maybeAutoRenameBranchOnFirstWork(
      {
        paneKey: '',
        worktreeId,
        tabId: undefined,
        state: 'working',
        prompt: 'add a test file',
        assistantMessage: undefined,
        isReplay: false
      },
      deps
    )
  const checkout = (name: string) => path.join(taskRoot, name)
  const branchOf = (name: string) => git(checkout(name), 'branch', '--show-current')
  const manifest = async () =>
    JSON.parse(await fs.readFile(path.join(taskRoot, '.orca-task-folder.json'), 'utf8'))
  return { root, meta, rename, checkout, branchOf, manifest, notifiedRepoIds }
}

beforeEach(() => {
  resetFirstWorkBranchRenameState()
})

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('first-work branch rename in a multi-repo task folder', () => {
  it('renames every companion on the generated branch and records the new name', async () => {
    const task = await createTaskFolder(['repo-b'])

    await task.rename()

    expect(task.branchOf('repo-a')).toBe('add-test-file')
    expect(task.branchOf('repo-b')).toBe('add-test-file')
    expect(task.meta.taskFolderMembers.map((entry) => entry.branch)).toEqual([
      'add-test-file',
      'add-test-file'
    ])
    const manifest = await task.manifest()
    expect(manifest.branchName).toBe('add-test-file')
    expect(manifest.members.map((entry: TaskFolderMemberCheckout) => entry.branch)).toEqual([
      'add-test-file',
      'add-test-file'
    ])
  })

  it('picks one name free in every member and leaves switched or published companions alone', async () => {
    const task = await createTaskFolder(['repo-b', 'repo-c', 'repo-d'])
    git(path.join(task.root, 'repo-b'), 'branch', 'add-test-file')
    git(task.checkout('repo-c'), 'checkout', '-q', '-b', 'side')
    git(task.root, 'init', '--bare', '-b', 'main', 'repo-d-origin.git')
    git(
      task.checkout('repo-d'),
      'remote',
      'add',
      'origin',
      path.join(task.root, 'repo-d-origin.git')
    )
    git(task.checkout('repo-d'), 'push', '-q', '-u', 'origin', 'nautilus')

    await task.rename()

    expect(task.branchOf('repo-a')).toBe('add-test-file-2')
    expect(task.branchOf('repo-b')).toBe('add-test-file-2')
    expect(task.branchOf('repo-c')).toBe('side')
    expect(task.branchOf('repo-d')).toBe('nautilus')
    expect(task.meta.taskFolderMembers.map((entry) => entry.branch)).toEqual([
      'add-test-file-2',
      'add-test-file-2',
      'nautilus',
      'nautilus'
    ])
    expect((await task.manifest()).branchName).toBe('add-test-file-2')
    expect(task.notifiedRepoIds).toEqual(['repo-b', 'repo-a'])
  })

  it('renames a companion created from its remote base branch', async () => {
    const task = await createTaskFolder(['repo-b'], ['repo-b'])

    await task.rename()

    expect(task.branchOf('repo-a')).toBe('add-test-file')
    expect(task.branchOf('repo-b')).toBe('add-test-file')
    expect(task.meta.taskFolderMembers.map((entry) => entry.branch)).toEqual([
      'add-test-file',
      'add-test-file'
    ])
  })

  it('keeps a companion created from its same-name remote branch tracking it, like the anchor', async () => {
    const task = await createTaskFolder(['repo-b'], ['repo-b'], 'nautilus')
    const upstreamOf = () =>
      git(task.checkout('repo-b'), 'rev-parse', '--abbrev-ref', 'nautilus@{upstream}')
    expect(upstreamOf()).toBe('origin/nautilus')

    await task.rename()

    expect(task.branchOf('repo-a')).toBe('add-test-file')
    expect(task.branchOf('repo-b')).toBe('nautilus')
    expect(upstreamOf()).toBe('origin/nautilus')
    expect(task.meta.taskFolderMembers.map((entry) => entry.branch)).toEqual([
      'add-test-file',
      'nautilus'
    ])
  })
})
