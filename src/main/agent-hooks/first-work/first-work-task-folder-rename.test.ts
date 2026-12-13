import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  maybeAutoRenameBranchOnFirstWork,
  resetFirstWorkBranchRenameState,
  type FirstWorkBranchRenameDeps
} from './first-work-branch-rename'
import { materializeCompanionMembersForWorktree } from '../../runtime/workspaces/task-folder/project-worktree-companion-members'
import {
  renameCurrentBranch,
  resolveUniqueBranchName,
  type GitExec
} from '../../git/worktrees/checkout/branch-rename'

// Only the text-generation service is replaced; rename admission, Git, locks and persistence are real.
vi.mock('../../text-generation/commit-message-text-generation', () => ({
  resolveCommitMessageSettings: () => ({ ok: true, params: { agentId: 'claude' } }),
  generateBranchNameFromContext: async () => ({ success: true, rawOutput: 'add-test-file' })
}))

const roots: string[] = []
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

beforeEach(() => resetFirstWorkBranchRenameState())
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture(reuseCompanionBranch = false) {
  const root = await mkdtemp(path.join(tmpdir(), 'orca-multi-rename-'))
  roots.push(root)
  const sources = [path.join(root, 'source-a'), path.join(root, 'source-b')]
  for (const source of sources) {
    await mkdir(source)
    git(source, 'init', '-q')
    git(source, 'config', 'user.email', 'test@example.com')
    git(source, 'config', 'user.name', 'Test User')
    git(source, 'config', 'commit.gpgSign', 'false')
    git(source, 'commit', '-q', '--allow-empty', '-m', 'initial')
  }
  const taskRoot = path.join(root, 'task')
  const anchor = path.join(taskRoot, 'repo-a')
  git(sources[0], 'worktree', 'add', '-b', 'gar', anchor)
  if (reuseCompanionBranch) {
    git(sources[1], 'branch', 'gar')
  }
  const folder = await materializeCompanionMembersForWorktree({
    plan: {
      projectId: 'project-1',
      anchor: {
        memberId: 'a',
        displayName: 'A',
        kind: 'git',
        sourcePath: sources[0],
        repoId: 'repo-a',
        segment: 'repo-a'
      },
      companions: [
        {
          memberId: 'b',
          displayName: 'B',
          kind: 'git',
          sourcePath: sources[1],
          repoId: 'repo-b',
          segment: 'repo-b'
        }
      ]
    },
    taskRootPath: taskRoot,
    anchorCheckoutPath: anchor,
    branchName: 'gar'
  })
  const worktreeId = `repo-a::${anchor}`
  let members = folder.members
  const deps: FirstWorkBranchRenameDeps = {
    readIncarnation: () => 'created-once',
    getSettings: () => ({ autoRenameBranchFromWork: true, branchPrefix: 'none' }),
    getRepo: () => ({
      id: 'repo-a',
      path: sources[0],
      displayName: 'A',
      badgeColor: '#000000',
      addedAt: 0
    }),
    getAgentEnvResolvers: () => undefined,
    getGenerationRuntime: () => ({ kind: 'host' }),
    getCurrentDisplayName: () => undefined,
    canRenameOrcaCreatedBranch: () => true,
    getTaskFolderRenameState: () => ({ id: folder.taskFolderId, root: taskRoot, members }),
    setTaskFolderRenameMembers: (_id, updated) => {
      members = updated
    },
    setDisplayName: () => {},
    setRenameError: () => {},
    resolveWorktreeIdForTab: () => worktreeId,
    onRenamed: () => {}
  }
  const run = () =>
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
  const manifestPath = path.join(taskRoot, '.orca-task-folder.json')
  const heads = () =>
    folder.members.map((member) => git(member.checkoutPath, 'branch', '--show-current'))
  return { sources, folder, run, heads, manifestPath, readMembers: () => members }
}

it.each([
  { collision: 'add-test-file', packed: false },
  { collision: 'add-test-file/child', packed: false },
  { collision: 'add-test-file/child', packed: true }
])(
  'renames every member around $collision (packed: $packed) and saves one name',
  async ({ collision, packed }) => {
    const f = await fixture()
    git(f.sources[1], 'branch', collision)
    if (packed) {
      git(f.sources[1], 'pack-refs', '--all', '--prune')
    }
    await f.run()
    expect(f.heads()).toEqual(['add-test-file-2', 'add-test-file-2'])
    expect(f.readMembers().map((member) => member.branch)).toEqual([
      'add-test-file-2',
      'add-test-file-2'
    ])
    const manifest = JSON.parse(await readFile(f.manifestPath, 'utf8'))
    expect(manifest.branchName).toBe('add-test-file-2')
    expect(manifest.members.map((member: { branch: string }) => member.branch)).toEqual([
      'add-test-file-2',
      'add-test-file-2'
    ])
    expect(git(f.sources[1], 'show-ref', '--verify', `refs/heads/${collision}`)).toContain(
      `refs/heads/${collision}`
    )
  }
)

it('rejects a name below an existing companion branch', async () => {
  const f = await fixture()
  git(f.sources[1], 'branch', 'team')
  const runs: GitExec[] = f.folder.members.map((member) => async (args) => ({
    stdout: git(member.checkoutPath, ...args),
    stderr: ''
  }))
  expect(
    await resolveUniqueBranchName(
      runs[0],
      'add-test-file',
      (leaf) => `team/${leaf}`,
      'gar',
      2,
      runs.slice(1)
    )
  ).toBeNull()
})

it('propagates a companion ref-list failure instead of selecting an occupied name', async () => {
  const f = await fixture()
  git(f.sources[1], 'branch', 'add-test-file')
  await writeFile(path.join(f.sources[1], '.git', 'packed-refs'), 'not-a-valid-packed-ref\n')
  expect(git(f.sources[1], 'show-ref', '--verify', 'refs/heads/add-test-file')).toContain(
    'refs/heads/add-test-file'
  )
  const runs: GitExec[] = f.folder.members.map((member) => async (args) => ({
    stdout: git(member.checkoutPath, ...args),
    stderr: ''
  }))
  await expect(
    resolveUniqueBranchName(runs[0], 'add-test-file', (leaf) => leaf, 'gar', 2, runs.slice(1))
  ).rejects.toThrow('packed-refs')
})

it.each([
  { current: 'gar', target: 'gar/add-test-file' },
  { current: 'add-test-file/gar', target: 'add-test-file' }
])('can rename $current to $target within its own namespace', async ({ current, target }) => {
  const f = await fixture()
  const cwd = f.folder.members[0].checkoutPath
  if (current !== 'gar') {
    git(cwd, 'branch', '-m', current)
  }
  const exec: GitExec = async (args) => ({ stdout: git(cwd, ...args), stderr: '' })
  expect(await resolveUniqueBranchName(exec, target, (leaf) => leaf, current, 2)).toBe(target)
  await renameCurrentBranch(exec, target)
  expect(git(cwd, 'branch', '--show-current')).toBe(target)
})

it.each(['published', 'reused'])(
  'preserves the whole task when a companion branch is %s',
  async (reason) => {
    const f = await fixture(reason === 'reused')
    if (reason === 'published') {
      git(f.sources[1], 'config', 'branch.gar.remote', '.')
      git(f.sources[1], 'config', 'branch.gar.merge', 'refs/heads/gar')
    }
    const before = await readFile(f.manifestPath, 'utf8')
    await f.run()
    expect(f.heads()).toEqual(['gar', 'gar'])
    expect(await readFile(f.manifestPath, 'utf8')).toBe(before)
  }
)

it('rolls back earlier members if a later Git rename fails', async () => {
  const f = await fixture()
  await writeFile(path.join(f.sources[1], '.git', 'refs', 'heads', 'add-test-file.lock'), '')
  const before = await readFile(f.manifestPath, 'utf8')
  await f.run()
  expect(f.heads()).toEqual(['gar', 'gar'])
  expect(f.readMembers().map((member) => member.branch)).toEqual(['gar', 'gar'])
  expect(await readFile(f.manifestPath, 'utf8')).toBe(before)
})
