import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project, ProjectHostSetup } from '../../../../shared/project/project-types'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-records'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { interruptedLocalWorktreeRemovalJob } from '../removal/runtime-interrupted-local-worktree-removal'
import { removeCompanionCheckout } from './companion-checkout-removal'
import {
  assertCompanionMembersCleanForRemoval,
  cleanupCompanionMembersForWorktree
} from './project-worktree-companion-cleanup'
import {
  materializePlainFolderTaskFolder,
  resolvePlainFolderMemberRelativePath
} from './plain-folder-task-folder'
import {
  maybeMaterializePlainFolderTaskFolder,
  resolvePlainFolderTaskRootPath
} from './plain-folder-task-folder-plan'

const tempDirs: string[] = []

async function materializeApiCompanion() {
  const parentRoot = await createTempDir('orca-plain-parent-marker-')
  const taskRoot = path.join(await createTempDir('orca-plain-task-marker-'), 'feat-marker')
  const apiPath = path.join(parentRoot, 'api')
  await fs.mkdir(apiPath, { recursive: true })
  initGitRepo(apiPath)
  const materialized = await materializePlainFolderTaskFolder({
    plan: {
      projectId: 'proj-acme',
      anchor: {
        memberId: 'member-anchor',
        displayName: 'acme-platform',
        kind: 'folder',
        sourcePath: parentRoot,
        segment: 'acme-platform'
      },
      companions: [
        {
          memberId: 'member-api',
          displayName: 'api',
          kind: 'git',
          sourcePath: apiPath,
          segment: 'api'
        }
      ]
    },
    taskRootPath: taskRoot,
    branchName: 'feat/marker'
  })
  const member = materialized.members.find((candidate) => candidate.memberId === 'member-api')
  if (!member?.gitMarkerInode) {
    throw new Error('expected a stamped api companion')
  }
  const markerStat = await fs.lstat(path.join(member.checkoutPath, '.git'))
  return { taskRoot, member, markerStat }
}

/** The state after a phone's delete removed the first checkout and refused at the companion. */
async function phoneDeleteRetry(
  taskRoot: string,
  member: TaskFolderMemberCheckout,
  purge: () => void
) {
  const repoPath = await createTempDir('orca-plain-anchor-')
  initGitRepo(repoPath)
  const repo = { id: 'repo', path: repoPath }
  const record: WorktreeRemovalRecord = {
    repoId: repo.id,
    worktreeId: 'repo::web',
    repoPath,
    worktreePath: path.join(taskRoot, 'web'),
    branch: 'feat/marker',
    head: '',
    force: true,
    keepCompanionChanges: true,
    deleteBranch: true,
    requestedAt: 1
  }
  const meta = { taskFolderRoot: taskRoot, taskFolderMembers: [member] }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store only serves repo/meta/settings lookups used by interrupted removal.
  const store = {
    getRepo: () => repo,
    getRepos: () => [repo],
    getSettings: () => ({}),
    getWorktreeMeta: () => meta,
    getWorktreeMetaForHost: () => meta,
    setWorktreeMeta: (_target: unknown, updates: Partial<typeof meta>) =>
      Object.assign(meta, updates)
  } as unknown as RuntimeStore
  return () =>
    interruptedLocalWorktreeRemovalJob(record, {
      store,
      acquireWatcherRemoval: async () => ({ finish: async () => {} }),
      closeWatchers: async () => {},
      preservedBranchCleanup: { remember: () => {}, preserveHead: (result) => result ?? {} },
      purge,
      onRemoved: () => {},
      publish: () => {}
    }).run(new AbortController().signal)
}

async function createTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initGitRepo(repoPath: string): void {
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoPath, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@orca.local'], {
    cwd: repoPath,
    stdio: 'ignore'
  })
  execFileSync('git', ['config', 'user.name', 'Orca Test'], { cwd: repoPath, stdio: 'ignore' })
  execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' })
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
})

describe('plain-folder multi-repo TaskFolder lifecycle', () => {
  it('materializes aligned worktrees + loose root symlinks and tears down safely without harming parent files', async () => {
    const parentRoot = await createTempDir('orca-plain-parent-')
    const taskRoot = path.join(await createTempDir('orca-plain-task-'), 'feat-billing')
    const apiPath = path.join(parentRoot, 'services', 'api')
    const skippedPath = path.join(parentRoot, 'skip')
    const hiddenPath = path.join(parentRoot, 'tools', 'hidden')
    await fs.mkdir(skippedPath)
    await fs.mkdir(hiddenPath, { recursive: true })
    initGitRepo(skippedPath)
    initGitRepo(hiddenPath)
    const webPath = path.join(parentRoot, 'web')
    await fs.mkdir(apiPath, { recursive: true })
    await fs.mkdir(webPath, { recursive: true })
    initGitRepo(apiPath)
    initGitRepo(webPath)
    const docs = path.join(parentRoot, 'docs')
    await fs.mkdir(docs)
    await fs.writeFile(path.join(docs, 'schema.json'), 'schema')
    const configPath = path.join(parentRoot, 'services', 'config.json')
    await fs.writeFile(configPath, '{}')
    const composePath = path.join(parentRoot, 'docker-compose.yml')
    await fs.writeFile(composePath, 'version: "3.9"\n', 'utf8')

    const materialized = await materializePlainFolderTaskFolder({
      plan: {
        projectId: 'proj-acme',
        anchor: {
          memberId: 'member-anchor',
          displayName: 'acme-platform',
          kind: 'folder',
          sourcePath: parentRoot,
          segment: 'acme-platform'
        },
        companions: [
          {
            memberId: 'member-api',
            displayName: 'api',
            kind: 'git',
            sourcePath: apiPath,
            segment: 'api'
          },
          {
            memberId: 'member-web',
            displayName: 'web',
            kind: 'git',
            sourcePath: webPath,
            segment: 'web'
          }
        ]
      },
      taskRootPath: taskRoot,
      branchName: 'feat/billing'
    })

    expect(materialized.members).toHaveLength(2)
    expect(materialized.linkedRootEntries.sort()).toEqual([
      'docker-compose.yml',
      'docs/schema.json',
      'services/config.json'
    ])
    await expect(fs.lstat(path.join(taskRoot, 'skip'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.lstat(path.join(taskRoot, 'tools', 'hidden'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
    expect(await fs.readFile(path.join(taskRoot, 'services', 'config.json'), 'utf8')).toBe('{}')

    expect(await fs.readFile(path.join(taskRoot, 'docs', 'schema.json'), 'utf8')).toBe('schema')
    await fs.unlink(path.join(taskRoot, 'docs', 'schema.json'))
    expect(await fs.readFile(path.join(docs, 'schema.json'), 'utf8')).toBe('schema')
    const apiCheckout = path.join(taskRoot, 'services', 'api')
    const webCheckout = path.join(taskRoot, 'web')
    const apiBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: apiCheckout,
      encoding: 'utf8'
    }).trim()
    const webBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: webCheckout,
      encoding: 'utf8'
    }).trim()
    expect(apiBranch).toBe('feat/billing')
    expect(webBranch).toBe('feat/billing')

    const linkedComposeStat = await fs.lstat(path.join(taskRoot, 'docker-compose.yml'))
    expect(
      linkedComposeStat.isSymbolicLink() ||
        (process.platform === 'win32' && linkedComposeStat.isFile())
    ).toBe(true)
    expect(await fs.readFile(path.join(taskRoot, 'docker-compose.yml'), 'utf8')).toBe(
      'version: "3.9"\n'
    )

    // Dirty check blocks removal when a Git member has uncommitted changes.
    await fs.writeFile(path.join(apiCheckout, 'dirty.txt'), 'uncommitted\n', 'utf8')
    await expect(
      assertCompanionMembersCleanForRemoval({
        members: materialized.members,
        anchorCheckoutPath: ''
      })
    ).rejects.toThrow(/uncommitted changes/i)
    // A phone forces every delete and never lists this file, so its force can't delete it.
    await expect(
      assertCompanionMembersCleanForRemoval({
        members: materialized.members,
        anchorCheckoutPath: '',
        force: true,
        checkForcedChanges: true
      })
    ).rejects.toThrow(/uncommitted changes: api/i)
    const apiMember = materialized.members.find((member) => member.checkoutPath === apiCheckout)
    assert(apiMember)
    // The last delete checks again, for a file written after the check above.
    await expect(
      cleanupCompanionMembersForWorktree({
        taskFolderRoot: taskRoot,
        members: [apiMember],
        anchorCheckoutPath: '',
        force: true,
        keepCompanionChanges: true
      })
    ).rejects.toThrow(/uncommitted changes/i)
    // Git's own check covers a file written after ours.
    await expect(
      removeCompanionCheckout(apiMember, 'feat/billing', {
        force: true,
        keepCompanionChanges: true
      })
    ).rejects.toThrow(/modified or untracked files/i)
    expect(await fs.readFile(path.join(apiCheckout, 'dirty.txt'), 'utf8')).toBe('uncommitted\n')

    await fs.rm(path.join(apiCheckout, 'dirty.txt'))

    // A moved checkout may still depend on its registered index.
    const movedCheckout = path.join(taskRoot, 'moved-web')
    await fs.rename(webCheckout, movedCheckout)
    await expect(
      assertCompanionMembersCleanForRemoval({
        members: materialized.members,
        anchorCheckoutPath: ''
      })
    ).rejects.toThrow(/web/)
    await fs.rename(movedCheckout, webCheckout)

    await assertCompanionMembersCleanForRemoval({
      members: materialized.members,
      anchorCheckoutPath: ''
    })

    // Cleanup removes worktrees, unlinks loose root symlinks, and preserves parent-folder files.
    await cleanupCompanionMembersForWorktree({
      taskFolderRoot: taskRoot,
      members: materialized.members,
      anchorCheckoutPath: '',
      deleteBranch: true
    })

    await expect(fs.lstat(taskRoot)).rejects.toThrow()
    expect(await fs.readFile(path.join(docs, 'schema.json'), 'utf8')).toBe('schema')
    expect(await fs.readFile(configPath, 'utf8')).toBe('{}')
    const parentCompose = await fs.readFile(composePath, 'utf8')
    expect(parentCompose).toBe('version: "3.9"\n')
  })

  it('shares a suffix when an unprefixed branch already exists in the second Git member', async () => {
    const parent = await createTempDir('orca-plain-branches-')
    const workspaceDir = await createTempDir('orca-plain-workspaces-')
    const companions = ['api', 'web'].map((id) => ({
      memberId: id,
      displayName: id,
      segment: id,
      kind: 'git' as const,
      sourcePath: path.join(parent, id)
    }))
    for (const { sourcePath } of companions) {
      await fs.mkdir(sourcePath)
      initGitRepo(sourcePath)
    }
    execFileSync('git', ['branch', 'billing'], { cwd: path.join(parent, 'web') })
    const plan = await resolvePlainFolderTaskRootPath({
      repo: {
        id: 'parent',
        path: parent,
        displayName: 'parent',
        badgeColor: '#000000',
        addedAt: 0,
        kind: 'folder'
      },
      companions,
      settings: { workspaceDir, nestWorkspaces: false, branchPrefix: 'none' },
      requestedName: 'billing',
      fallbackId: 'abc123'
    })
    expect(Object.fromEntries(plan.memberBranchNames)).toEqual({
      api: 'billing-2',
      web: 'billing-2'
    })
    expect(await fs.readdir(workspaceDir)).toEqual(['billing-2'])
  })

  it("suffixes every member past one member's remote-only branch, in each repo's prefix case", async () => {
    const parentRoot = await createTempDir('orca-plain-parent-prefix-')
    const workspaceDir = await createTempDir('orca-plain-task-prefix-')
    const apiPath = path.join(parentRoot, 'api')
    const webPath = path.join(parentRoot, 'web')
    for (const repoPath of [apiPath, webPath]) {
      await fs.mkdir(repoPath)
      initGitRepo(repoPath)
    }
    execFileSync('git', ['config', 'core.ignorecase', 'true'], { cwd: webPath })
    execFileSync('git', ['branch', 'neil/old'], { cwd: webPath })
    execFileSync('git', ['remote', 'add', 'origin', webPath], { cwd: webPath })
    execFileSync('git', ['update-ref', 'refs/remotes/origin/neil/ui-tweaks', 'HEAD'], {
      cwd: webPath
    })
    const repo: Repo = {
      id: 'parent',
      path: parentRoot,
      displayName: 'parent',
      badgeColor: '#000000',
      addedAt: 0,
      kind: 'folder'
    }
    const project: Project = {
      id: 'proj',
      displayName: 'proj',
      badgeColor: '#000000',
      sourceRepoIds: [repo.id],
      members: [apiPath, webPath].map((sourcePath) => ({
        id: path.basename(sourcePath),
        displayName: path.basename(sourcePath),
        kind: 'git',
        sourcePath,
        sourceHostId: 'local'
      })),
      createdAt: 0,
      updatedAt: 0
    }
    const setup: ProjectHostSetup = {
      id: 'setup',
      projectId: project.id,
      hostId: 'local',
      repoId: repo.id,
      path: parentRoot,
      displayName: 'parent',
      setupState: 'ready',
      setupMethod: 'legacy-repo',
      createdAt: 0,
      updatedAt: 0
    }
    const materialized = await maybeMaterializePlainFolderTaskFolder({
      store: {
        getProjects: () => [project],
        getProjectHostSetups: () => [setup],
        getRepos: () => [repo],
        getRepo: () => repo
      },
      repo,
      settings: {
        workspaceDir,
        nestWorkspaces: false,
        branchPrefix: 'custom',
        branchPrefixCustom: 'Neil'
      },
      requestedName: 'ui-tweaks',
      fallbackId: 'abc123'
    })
    const listBranches = (cwd: string): string[] =>
      execFileSync('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], {
        cwd,
        encoding: 'utf8'
      })
        .trim()
        .split(/\r?\n/)

    expect(materialized?.members.map((member) => member.branch)).toEqual([
      'Neil/ui-tweaks-2',
      'neil/ui-tweaks-2'
    ])
    expect(await fs.readdir(workspaceDir)).toEqual(['ui-tweaks-2'])
    expect(listBranches(apiPath)).toEqual(['Neil/ui-tweaks-2', 'main'])
    expect(listBranches(webPath)).toEqual(['main', 'neil/old', 'neil/ui-tweaks-2'])
  })

  it('preserves user files in .orca after the last checkout is removed', async () => {
    const taskFolderRoot = await createTempDir('orca-plain-notes-')
    const notes = path.join(taskFolderRoot, '.orca', 'notes.md')
    await fs.mkdir(path.dirname(notes))
    await fs.writeFile(notes, 'draft')
    await cleanupCompanionMembersForWorktree({
      taskFolderRoot,
      members: [],
      anchorCheckoutPath: ''
    })
    expect(await fs.readFile(notes, 'utf8')).toBe('draft')
  })

  it('preserves a companion branch pushed to its own upstream when not merged into base', async () => {
    const parentRoot = await createTempDir('orca-plain-parent-upstream-')
    const originPath = path.join(await createTempDir('orca-plain-origin-'), 'api.git')
    const taskRoot = path.join(await createTempDir('orca-plain-task-upstream-'), 'feat-unmerged')
    const apiPath = path.join(parentRoot, 'api')
    await fs.mkdir(apiPath, { recursive: true })
    initGitRepo(apiPath)
    execFileSync('git', ['init', '-q', '--bare', originPath], { stdio: 'ignore' })
    execFileSync('git', ['remote', 'add', 'origin', originPath], { cwd: apiPath, stdio: 'ignore' })
    execFileSync('git', ['push', '-q', '-u', 'origin', 'main'], { cwd: apiPath, stdio: 'ignore' })
    execFileSync('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], {
      cwd: apiPath,
      stdio: 'ignore'
    })

    const materialized = await materializePlainFolderTaskFolder({
      plan: {
        projectId: 'proj-acme',
        anchor: {
          memberId: 'member-anchor',
          displayName: 'acme-platform',
          kind: 'folder',
          sourcePath: parentRoot,
          segment: 'acme-platform'
        },
        companions: [
          {
            memberId: 'member-api',
            displayName: 'api',
            kind: 'git',
            sourcePath: apiPath,
            segment: 'api'
          }
        ]
      },
      taskRootPath: taskRoot,
      branchName: 'feat/unmerged-companion'
    })

    const apiCheckout = path.join(taskRoot, 'api')
    await fs.writeFile(path.join(apiCheckout, 'work.txt'), 'unmerged\n', 'utf8')
    execFileSync('git', ['add', 'work.txt'], { cwd: apiCheckout, stdio: 'ignore' })
    execFileSync('git', ['commit', '-qm', 'unmerged work'], { cwd: apiCheckout, stdio: 'ignore' })
    execFileSync('git', ['push', '-q', '-u', 'origin', 'feat/unmerged-companion'], {
      cwd: apiCheckout,
      stdio: 'ignore'
    })
    const expectedHead = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: apiCheckout,
      encoding: 'utf8'
    }).trim()

    await cleanupCompanionMembersForWorktree({
      taskFolderRoot: taskRoot,
      members: materialized.members,
      anchorCheckoutPath: '',
      deleteBranch: true
    })

    const remainingHead = execFileSync('git', ['rev-parse', 'refs/heads/feat/unmerged-companion'], {
      cwd: apiPath,
      encoding: 'utf8'
    }).trim()
    expect(remainingHead).toBe(expectedHead)
  })

  it.each([
    {
      name: 'a different inode',
      replace: (stamp: { dev: number; ino: number }) => ({
        gitMarkerInode: `${stamp.dev}:${stamp.ino + 1}`
      })
    },
    {
      name: 'a mismatched gitdir',
      replace: () => ({ gitdirPath: path.join(os.tmpdir(), 'orca-unrelated-gitdir') })
    }
  ])('refuses to remove a companion checkout with $name', async ({ replace }) => {
    const { taskRoot, member, markerStat } = await materializeApiCompanion()
    const replaced = { ...member, ...replace(markerStat) }

    await expect(
      cleanupCompanionMembersForWorktree({
        taskFolderRoot: taskRoot,
        members: [replaced],
        anchorCheckoutPath: ''
      })
    ).rejects.toThrow(
      /Failed to remove companion checkouts: api \(Checkout (marker )?identity mismatch/
    )

    expect((await fs.lstat(member.checkoutPath)).isDirectory()).toBe(true)
  })

  it.each([
    { name: 'on its branch', detach: false },
    { name: 'without a branch', detach: true }
  ])("a phone's delete retry keeps a companion's work $name", async ({ detach }) => {
    const { taskRoot, member } = await materializeApiCompanion()
    const { checkoutPath, sourcePath } = member
    const draft = path.join(checkoutPath, 'draft.txt')
    await fs.writeFile(draft, 'late\n')
    const purge = vi.fn()
    const retry = await phoneDeleteRetry(taskRoot, member, purge)

    await expect(retry()).rejects.toThrow(/uncommitted changes: api/i)
    expect(await fs.readFile(draft, 'utf8')).toBe('late\n')
    expect(purge).not.toHaveBeenCalled()

    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
    if (detach) {
      git(checkoutPath, 'checkout', '-q', '--detach')
    }
    git(checkoutPath, 'add', '.')
    git(checkoutPath, 'commit', '-qm', 'keep the draft')
    const head = git(checkoutPath, 'rev-parse', 'HEAD')
    await retry()
    expect(purge).toHaveBeenCalledOnce()
    await expect(fs.stat(checkoutPath)).rejects.toThrow(/ENOENT/)
    expect(git(sourcePath, 'branch', '--format=%(objectname)', '--contains', head)).toBe(head)
  })

  it.each([
    { name: 'a different identity', gitMarkerInode: '1:1', breakLink: false },
    { name: 'a broken Git link', gitMarkerInode: undefined, breakLink: true }
  ])(
    "a phone's delete retry finishes and keeps a companion with $name",
    async ({ gitMarkerInode, breakLink }) => {
      const { taskRoot, member } = await materializeApiCompanion()
      if (breakLink) {
        await fs.writeFile(
          path.join(member.checkoutPath, '.git'),
          `gitdir: ${path.join(taskRoot, 'missing')}\n`
        )
      }
      const kept = { ...member, gitMarkerInode: gitMarkerInode ?? member.gitMarkerInode }
      const purge = vi.fn()
      const retry = await phoneDeleteRetry(taskRoot, kept, purge)
      await retry()
      expect(purge).toHaveBeenCalledOnce()
      expect((await fs.lstat(member.checkoutPath)).isDirectory()).toBe(true)
    }
  )

  it('keeps nested relative paths starting with .. while rejecting parent traversal', () => {
    const anchor = path.join(os.tmpdir(), 'orca-anchor')
    const nested = resolvePlainFolderMemberRelativePath(
      anchor,
      {
        memberId: 'm-nested',
        displayName: 'api',
        kind: 'git',
        sourcePath: path.join(anchor, '..packages', 'api'),
        segment: 'api'
      },
      new Set()
    )
    const outside = resolvePlainFolderMemberRelativePath(
      anchor,
      {
        memberId: 'm-outside',
        displayName: 'escape',
        kind: 'git',
        sourcePath: path.join(anchor, '..', 'escape', 'api'),
        segment: 'escape'
      },
      new Set()
    )

    expect(nested).toBe('..packages/api')
    expect(outside).toBe('escape')
  })
})
