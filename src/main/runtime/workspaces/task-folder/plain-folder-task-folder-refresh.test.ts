import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getDefaultPersistedState,
  getDefaultSettings
} from '../../../../shared/orca-profiles/constants'
import type { Project, ProjectHostSetup } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { createFolderWorkspace } from '../../../ipc/worktrees/create/folder-workspace-creation'
import type { Store } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createStore,
  testState,
  writeDataFile
} from '../../../persistence/persistence-test-harness'
import { maybeMaterializePlainFolderTaskFolder } from './plain-folder-task-folder-plan'
import { addTaskFolderGitMember } from './task-folder-git'
import { refreshInferredTaskFolderBase } from './task-folder-member-base-refresh'

const tempRoots: string[] = []

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', `core.hooksPath=${path.join(cwd, '.no-fixture-hooks')}`, ...args],
    {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }
  ).trim()
}

function commit(cwd: string, subject: string): string {
  git(
    cwd,
    '-c',
    'user.name=Orca Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-m',
    subject
  )
  return git(cwd, 'rev-parse', 'HEAD')
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-folder-base-test-'))
  tempRoots.push(root)
  const anchor = path.join(root, 'project')
  await fs.mkdir(anchor)
  return { root, anchor }
}

type Repository = {
  folder: string
  bare: string
  initial: string
  remote: string
  branch: string
  name: string
}

async function staleClone(
  { root, anchor }: Awaited<ReturnType<typeof fixture>>,
  name: string,
  branch = 'main'
): Promise<Repository> {
  const bare = path.join(root, `${name}-origin.git`)
  const writer = path.join(root, `${name}-writer`)
  const folder = path.join(anchor, name)
  git(root, 'init', '--bare', bare)
  git(bare, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`)
  await fs.mkdir(writer)
  git(writer, 'init')
  git(writer, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`)
  await fs.writeFile(path.join(writer, 'README.md'), 'Original content\n')
  git(writer, 'add', 'README.md')
  const initial = commit(writer, 'First remote commit')
  git(writer, 'push', bare, branch)
  git(root, 'clone', bare, folder)
  git(folder, 'config', 'branch.autoSetupMerge', 'true')
  await fs.writeFile(path.join(writer, 'README.md'), 'Updated remote content\n')
  git(writer, 'add', 'README.md')
  const remote = commit(writer, 'Second remote commit')
  git(writer, 'push', bare, branch)
  return { folder, bare, initial, remote, branch, name }
}

function ref(repo: Repository, name: string): string {
  return git(repo.folder, 'rev-parse', name)
}

async function createTask(
  { root, anchor }: Awaited<ReturnType<typeof fixture>>,
  repositories: Repository[],
  refresh: boolean,
  requestedName: string,
  memberBaseBranches?: Record<string, string>,
  entry: 'planner' | 'desktop' = 'planner',
  verifyInferredBaseMetadata = false
) {
  const repo: Repo = {
    id: 'fixture-folder',
    kind: 'folder',
    path: anchor,
    displayName: 'Fixture project',
    badgeColor: '#000000',
    addedAt: 0
  }
  const project: Project = {
    id: 'fixture-project',
    displayName: repo.displayName,
    badgeColor: repo.badgeColor,
    members: repositories.map(({ name, folder }) => ({
      id: name,
      displayName: name,
      kind: 'git',
      sourcePath: folder,
      sourceHostId: 'local'
    })),
    sourceRepoIds: [repo.id],
    createdAt: 0,
    updatedAt: 0
  }
  const setup: ProjectHostSetup = {
    id: 'fixture-setup',
    projectId: project.id,
    repoId: repo.id,
    hostId: 'local',
    path: anchor,
    displayName: repo.displayName,
    kind: 'folder',
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 0,
    updatedAt: 0
  }
  const settings = {
    ...getDefaultSettings(root),
    nestWorkspaces: false,
    workspaceDir: path.join(root, 'workspaces'),
    refreshLocalBaseRefOnWorktreeCreate: refresh
  }
  const store = {
    getRepo: (id: string) => (id === repo.id ? repo : undefined),
    getProjects: () => [project],
    getProjectHostSetups: () => [setup],
    getSettings: () => settings,
    setWorktreeMeta: (
      _target: Parameters<Store['setWorktreeMeta']>[0],
      updates: Parameters<Store['setWorktreeMeta']>[1]
    ): ReturnType<Store['setWorktreeMeta']> => ({
      displayName: repo.displayName,
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      ...updates
    })
  } satisfies Pick<
    Store,
    'getRepo' | 'getSettings' | 'getProjects' | 'getProjectHostSetups' | 'setWorktreeMeta'
  >
  function desktopStore(): Store {
    testState.dir = path.join(root, 'desktop-store')
    writeDataFile({
      ...getDefaultPersistedState(testState.dir),
      repos: [repo],
      projects: [project],
      projectHostSetups: [setup],
      settings
    })
    return createStore()
  }
  const members =
    entry === 'desktop'
      ? (
          await createFolderWorkspace(
            { repoId: repo.id, name: requestedName, setupDecision: 'skip', memberBaseBranches },
            repo,
            desktopStore()
          )
        ).worktree.taskFolderMembers
      : (
          await maybeMaterializePlainFolderTaskFolder({
            store,
            repo,
            requestedName,
            fallbackId: 'fixture',
            settings,
            memberBaseBranches
          })
        )?.members
  if (!members) {
    throw new Error('Fixture did not materialize a TaskFolder')
  }
  if (verifyInferredBaseMetadata) {
    // Checkout pins are not integration targets; allow future project bases to be discovered.
    expect(members.every((member) => member.baseRef === undefined)).toBe(true)
  }
  return new Map(
    members.map((member) => [member.memberId, git(member.checkoutPath, 'rev-parse', 'HEAD')])
  )
}

afterEach(async () => {
  await closeTestStores()
  for (const root of tempRoots.splice(0)) {
    await fs.rm(root, { force: true, recursive: true })
  }
})

describe('plain-folder TaskFolder base refresh', () => {
  it('refreshes participating task branches without moving shared local bases', async () => {
    const project = await fixture()
    const [clean, dirty, diverged, ahead, ignored] = await Promise.all([
      staleClone(project, 'clean', 'master'),
      staleClone(project, 'dirty'),
      staleClone(project, 'diverged'),
      staleClone(project, 'ahead'),
      staleClone(project, 'ignored')
    ])
    // Even an inactive base stays unchanged: an independent checkout can claim it at any time.
    git(clean.folder, 'switch', '-c', 'working-copy')
    // Worktree is checked out on the dirty local base and cannot be merged.
    await fs.writeFile(path.join(dirty.folder, 'README.md'), 'Uncommitted content\n')
    // Local and remote each advanced from initial, so neither can fast-forward to the other.
    await fs.writeFile(path.join(diverged.folder, 'local.txt'), 'Local-only content\n')
    git(diverged.folder, 'add', 'local.txt')
    const divergentLocal = commit(diverged.folder, 'Preserve divergent commit')
    // Fetch by URL rather than remote name so the clone's tracking ref stays stale.
    git(ahead.folder, 'fetch', ahead.bare, ahead.branch)
    git(ahead.folder, 'merge', '--ff-only', 'FETCH_HEAD')
    await fs.writeFile(path.join(ahead.folder, 'ahead.txt'), 'Ahead-only content\n')
    git(ahead.folder, 'add', 'ahead.txt')
    const aheadLocal = commit(ahead.folder, 'Preserve ahead-only commit')

    const heads = await createTask(
      project,
      [clean, dirty, diverged, ahead],
      true,
      'refresh-bases',
      undefined,
      'desktop'
    )
    expect(Object.fromEntries(heads)).toEqual({
      clean: clean.remote,
      dirty: dirty.remote,
      diverged: divergentLocal,
      ahead: aheadLocal
    })
    // Refreshing an inferred base must preserve the implicit HEAD behavior: no upstream.
    for (const repository of [clean, dirty, diverged, ahead]) {
      expect(
        git(
          repository.folder,
          'for-each-ref',
          '--format=%(refname):%(upstream)',
          'refs/heads/refresh-bases'
        )
      ).toBe('refs/heads/refresh-bases:')
    }
    expect(ref(clean, clean.branch)).toBe(clean.initial)
    expect(git(clean.folder, 'symbolic-ref', 'HEAD')).toBe('refs/heads/working-copy')
    expect(ref(clean, 'working-copy')).toBe(clean.initial)
    expect(ref(dirty, dirty.branch)).toBe(dirty.initial)
    expect(await fs.readFile(path.join(dirty.folder, 'README.md'), 'utf8')).toBe(
      'Uncommitted content\n'
    )
    expect(ref(diverged, diverged.branch)).toBe(divergentLocal)
    expect(ref(ahead, ahead.branch)).toBe(aheadLocal)
    expect(ref(ignored, ignored.branch)).toBe(ignored.initial)
    expect(ref(ignored, `refs/remotes/origin/${ignored.branch}`)).toBe(ignored.initial)
  })

  it('starts the task at the fresh remote commit without updating a checked-out base', async () => {
    const project = await fixture()
    const checkedOut = await staleClone(project, 'checked-out')
    const readme = path.join(checkedOut.folder, 'README.md')
    const sourceBefore = await fs.readFile(readme)

    const heads = await createTask(
      project,
      [checkedOut],
      true,
      'fresh-task',
      undefined,
      'planner',
      true
    )
    expect(Object.fromEntries(heads)).toEqual({ 'checked-out': checkedOut.remote })
    expect(git(checkedOut.folder, 'symbolic-ref', 'HEAD')).toBe(`refs/heads/${checkedOut.branch}`)
    expect(git(checkedOut.folder, 'status', '--porcelain')).toBe('')
    const sourceAfter = await fs.readFile(readme)
    expect(sourceAfter.byteLength).toBe(sourceBefore.byteLength)
    expect(sourceAfter.equals(sourceBefore)).toBe(true)
    expect(ref(checkedOut, checkedOut.branch)).toBe(checkedOut.initial)
  })

  it.each(
    [
      ['+refs/heads/release:refs/remotes/origin/main'],
      ['+refs/heads/*:refs/remotes/origin/*', '^refs/heads/main'],
      ['+refs/heads/*:refs/remotes/origin/*', '+refs/heads/release:refs/remotes/origin/main'],
      ['+refs/heads/main:refs/remotes/origin/main', '+release:refs/remotes/origin/main'],
      ['+refs/heads/*:refs/remotes/origin/*', '+release:refs/remotes/origin/main'],
      ['+refs/heads/*:refs/remotes/origin/*', '+refs/heads/release:remotes/origin/main']
    ].map((refspecs) => ({ refspecs }))
  )(
    'preserves inferred tracking ref when configured sources do not uniquely own it: $refspecs',
    async ({ refspecs }) => {
      const project = await fixture()
      const member = await staleClone(project, 'mapped')
      git(member.bare, 'update-ref', 'refs/heads/release', member.initial)
      git(member.folder, 'symbolic-ref', '--delete', 'refs/remotes/origin/HEAD')
      git(member.folder, 'config', '--unset-all', 'remote.origin.fetch')
      for (const refspec of refspecs) {
        git(member.folder, 'config', '--add', 'remote.origin.fetch', refspec)
      }

      const heads = await createTask(project, [member], true, 'mapped-task')
      expect(heads.get(member.name)).toBe(member.initial)
      expect(ref(member, 'refs/remotes/origin/main')).toBe(member.initial)
    }
  )

  it('starts from the advertised default rather than a stale origin HEAD', async () => {
    const project = await fixture()
    const member = await staleClone(project, 'renamed', 'master')
    const writer = path.join(project.root, 'renamed-writer')
    git(writer, 'switch', '-c', 'main', member.initial)
    await fs.writeFile(path.join(writer, 'renamed.txt'), 'New default branch\n')
    git(writer, 'add', 'renamed.txt')
    const newDefault = commit(writer, 'New default commit')
    git(writer, 'push', member.bare, 'main')
    git(member.bare, 'symbolic-ref', 'HEAD', 'refs/heads/main')

    const heads = await createTask(project, [member], true, 'renamed-task')
    expect(heads.get(member.name)).toBe(newDefault)
    expect(ref(member, 'refs/remotes/origin/master')).toBe(member.initial)
    expect(git(member.folder, 'symbolic-ref', 'refs/remotes/origin/HEAD')).toBe(
      'refs/remotes/origin/master'
    )
  })

  it.each(['inferred', 'failed', 'empty'])(
    'preserves the starting commit if source HEAD changes during %s refresh',
    async (refresh) => {
      const project = await fixture()
      const member = await staleClone(project, 'concurrent')
      await fs.writeFile(path.join(member.folder, 'local.txt'), 'Local-only change\n')
      git(member.folder, 'add', 'local.txt')
      const startingCommit = commit(member.folder, 'Local task start')
      git(member.folder, 'branch', 'other', member.initial)
      const checkoutPath = path.join(project.root, 'concurrent-task')
      const base = await addTaskFolderGitMember({
        repoPath: member.folder,
        memberDisplayName: member.name,
        checkoutPath,
        branchName: 'concurrent-task',
        refreshRemoteBase: true,
        refreshUnconfiguredBase: async (repoPath, head) => {
          git(repoPath, 'switch', 'other')
          if (refresh === 'failed') {
            throw new Error('Optional refresh failed')
          }
          if (refresh === 'empty') {
            return ''
          }
          return refreshInferredTaskFolderBase(repoPath, head)
        }
      })

      expect(git(checkoutPath, 'rev-parse', 'HEAD')).toBe(startingCommit)
      expect(ref(member, 'HEAD')).toBe(member.initial)
      expect(ref(member, member.branch)).toBe(startingCommit)
      expect(base).toBeUndefined()
    }
  )

  it('keeps local HEAD if the remote default cannot be read', async () => {
    const project = await fixture()
    const member = await staleClone(project, 'offline')
    git(member.folder, 'remote', 'set-url', 'origin', path.join(project.root, 'missing.git'))

    const heads = await createTask(project, [member], true, 'offline-task')
    expect(heads.get(member.name)).toBe(member.initial)
    expect(ref(member, 'refs/remotes/origin/main')).toBe(member.initial)
  })

  it('does not fetch when opted out or when refusing an existing task branch', async () => {
    const project = await fixture()
    const [disabled, existing] = await Promise.all([
      staleClone(project, 'disabled'),
      staleClone(project, 'existing')
    ])
    const disabledHeads = await createTask(project, [disabled], false, 'opt-out')
    expect(disabledHeads.get(disabled.name)).toBe(disabled.initial)
    expect(ref(disabled, 'refs/remotes/origin/main')).toBe(disabled.initial)

    git(existing.folder, 'branch', 'reuse')
    await expect(createTask(project, [existing], true, 'reuse')).rejects.toThrow(
      'Branch "reuse" already exists'
    )
    expect(ref(existing, existing.branch)).toBe(existing.initial)
    expect(ref(existing, 'refs/remotes/origin/main')).toBe(existing.initial)
  })

  it('keeps a differently named task untracked for an explicitly requested remote member base', async () => {
    const project = await fixture()
    const remote = await staleClone(project, 'remote')
    const heads = await createTask(project, [remote], true, 'remote-override', {
      remote: 'refs/remotes/origin/main'
    })
    expect(heads.get(remote.name)).toBe(remote.remote)
    expect(ref(remote, remote.branch)).toBe(remote.initial)
    expect(
      git(remote.folder, 'for-each-ref', '--format=%(upstream)', 'refs/heads/remote-override')
    ).toBe('')
  })

  it('keeps an explicitly qualified local member base instead of refreshing it', async () => {
    const project = await fixture()
    const local = await staleClone(project, 'local')
    const heads = await createTask(project, [local], true, 'local-override', {
      local: 'refs/heads/main'
    })
    expect(heads.get(local.name)).toBe(local.initial)
    expect(ref(local, local.branch)).toBe(local.initial)
    expect(ref(local, 'refs/remotes/origin/main')).toBe(local.initial)
  })
})
